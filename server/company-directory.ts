import { dimension, embed } from "./directory-embedding.ts";
import { isPublished, type DirectoryEntry, type DirectoryQuery, type DirectoryPage } from "../shared/company-directory.ts";

const normalize = (text: string) => text.normalize("NFKC").toLowerCase();

const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

export function directoryHint(rows: Iterable<{ entry: DirectoryEntry }>, saved: ReadonlySet<string>, text: string, named = false) {
  const terms = new Set<string>();
  for (const { segment, isWordLike } of segmenter.segment(normalize(text))) {
    if (isWordLike && segment.length > 1) terms.add(segment);
  }
  if (!terms.size) return;
  let best = named ? 0 : 1;
  let candidate: DirectoryEntry | undefined;
  for (const { entry } of rows) {
    if (!isPublished(entry) || entry.online === false) continue;
    const name = normalize(entry.name);
    const description = normalize(entry.capabilities[0] ?? "");
    let subject = 0, fields = 0;
    for (const word of terms) {
      if (name.includes(word)) subject++;
      else if (description.includes(word)) fields++;
    }
    const score = subject + fields;
    if (score < best) continue;
    candidate = score > best && subject && (fields || named) ? entry : undefined;
    best = score;
  }
  if (candidate && !saved.has(candidate.target!)) {
    const profile = normalize(candidate.name + " " + candidate.capabilities[0]);
    return { name: candidate.name, ...(named && { capability: candidate.capabilities[0] }), matched: [...terms].filter(word => profile.includes(word)) };
  }
}

function includesKind(entry: DirectoryEntry, kind: DirectoryQuery["kind"]) {
  if (kind === "published") return isPublished(entry);
  if (kind === "company") return entry.kind === "company" || (isPublished(entry) && entry.owner?.official);
  if (kind === "capability") return entry.kind !== "person";
  return kind === "all" || kind === entry.kind;
}

function lexicalMatches(entries: DirectoryEntry[], input: DirectoryQuery) {
  const { query, kind, owner } = input;
  const words = normalize(query).split(/\s+/).filter(Boolean);
  const personQuery = kind === "person" && words.length > 1 ? ` ${words.join(" ")} ` : "";
  const matches: { entry: DirectoryEntry; score: number }[] = [];
  for (const row of entries) {
    if (owner && row.owner?.email !== owner) continue;
    if (!includesKind(row, kind)) continue;
    const name = normalize(row.name);
    const identity = row.owner ? normalize([row.owner.name, row.owner.email, row.owner.department].join(" ")) : "";
    const email = row.owner?.email;
    let shared = "";
    if (email && personQuery && (personQuery.includes(` ${name} `) || words.includes(email))) {
      shared = normalize(entries.filter(e => e.kind === "agent" && e.owner?.email === email)
        .flatMap(e => [e.name, ...e.capabilities]).join(" "));
    }
    const groups = kind === "capability" ? row.capabilities.map(c => [c]) : [row.capabilities];
    for (const capabilities of groups) {
      const description = row.kind === "person" ? shared : normalize(capabilities.join(" "));
      const ownerName = row.owner ? normalize(row.owner.name) : "";
      let score = 0;
      for (const word of words) {
        if (name === word || row.owner?.email === word) score += 8;
        else if (name.startsWith(word)) score += 6;
        else if (name.includes(word)) score += 4;
        else if (identity.includes(word)) score += 3;
        else if (description.includes(word)) score += 2;
        else if (row.kind === "agent" && ownerName && word.startsWith(ownerName)) {
          const term = word.slice(ownerName.length).replace(/^的/, "");
          if (!term || (!name.includes(term) && !description.includes(term))) { score = -1; break; }
          score += 5;
        }
        else { score = -1; break; }
      }
      if (score >= 0) matches.push({ entry: { ...row, capabilities }, score: words.length ? score / words.length : 0 });
    }
  }
  return matches;
}

export function searchDirectory(entries: DirectoryEntry[], input: DirectoryQuery): DirectoryPage {
  const { offset, limit } = input;
  const matches = lexicalMatches(entries, input);
  if (input.query) matches.sort((a, b) => b.score - a.score);
  return { entries: matches.slice(offset, offset + limit).map(m => m.entry), total: matches.length };
}

export async function searchLocal(index: {
  rows: Map<string, { entry: DirectoryEntry; vectors: Float32Array }>;
  saved: Set<string>;
  semantic: boolean;
}, input: DirectoryQuery & { suggestNames?: boolean }): Promise<DirectoryPage & { otherNames?: string[]; allNamesShown?: boolean }> {
  const rows = [...index.rows.values()].filter(({ entry }) => !input.savedOnly || (entry.target && index.saved.has(entry.target)));
  const keyword = lexicalMatches(rows.map(r => r.entry), input);
  const exact = keyword.some(({ entry }) => normalize(entry.name) === normalize(input.query) || entry.owner?.email === input.query);
  const semantic = index.semantic && input.kind !== "person" && !!input.query && !exact && (input.semantic || !keyword.length);
  const ranked = new Map<string, { entry: DirectoryEntry; score: number }>();
  function add(entry: DirectoryEntry, score: number, similarity?: number) {
    const saved = isPublished(entry) && !!entry.target && index.saved.has(entry.target);
    const key = JSON.stringify([entry.kind, entry.target ?? entry.owner?.email, input.kind === "capability" && entry.capabilities[0]]);
    const prior = ranked.get(key);
    const match = !input.query ? undefined : similarity === undefined ? "keyword" : prior?.entry.match === "keyword" ? "hybrid" : "semantic";
    const total = score + (saved ? 0.045 : 0) - (entry.online === false ? 3 : 0);
    if (prior && prior.score >= total) {
      if (match === "hybrid") Object.assign(prior.entry, { similarity, match });
      return;
    }
    ranked.set(key, { entry: { ...entry, saved, match, similarity }, score: total });
  }
  for (const { entry, score } of keyword) {
    const exactName = normalize(entry.name) === normalize(input.query) || entry.owner?.email === input.query;
    add(entry, !input.query ? 0 : exactName ? 2 : 0.55 + score * 0.065);
  }
  const nameScores = new Map<string, number>();
  if (semantic) {
    const query = await embed(input.query);
    const terms = normalize(input.query).split(/\s+/).filter(Boolean);
    const shortQuery = input.suggestNames && input.kind === "capability" && terms.length <= 2;
    const words = shortQuery && terms.length === 1
      ? [...segmenter.segment(terms[0]!)].filter(w => w.isWordLike && w.segment.length > 1) : [];
    const field = words.length > 1 ? words.at(-1)!.segment : "";
    const nearMatches: { entry: DirectoryEntry; capability: string; score: number }[] = [];
    let bestScore = 0, runnerUp = 0;
    for (const { entry, vectors } of rows) {
      if (entry.kind === "person" || (input.owner && entry.owner?.email !== input.owner)) continue;
      if (!includesKind(entry, input.kind)) continue;
      let providerScore = 0, capabilityIndex = 0;
      for (let i = 0; i < vectors.length; i += dimension) {
        let score = 0;
        for (let j = 0; j < dimension; j++) score += query[j]! * vectors[i + j]!;
        if (score > providerScore) { providerScore = score; capabilityIndex = i / dimension; }
        if (score < 0.55 && terms.length > 1) {
          const text = normalize(entry.name + " " + entry.capabilities[i / dimension]);
          const hits = terms.filter(word => word.length > 1 && text.includes(word));
          if (hits.length >= 2 || hits.some(word => word.length >= 4)) {
            add({ ...entry, capabilities: [entry.capabilities[i / dimension]!] }, 0.55 + 0.1 * hits.length / terms.length);
          }
        }
        if (score < 0.55) {
          if (input.suggestNames) nameScores.set(entry.name, Math.max(score, nameScores.get(entry.name) ?? -1));
          continue;
        }
        add({ ...entry, capabilities: [entry.capabilities[i / dimension]!] }, score, Number(score.toFixed(3)));
      }
      if (shortQuery && entry.online !== false) {
        if (providerScore > bestScore) { runnerUp = bestScore; bestScore = providerScore; }
        else if (providerScore > runnerUp) runnerUp = providerScore;
        if (providerScore >= 0.45 && providerScore < 0.55) nearMatches.push({ entry, capability: entry.capabilities[capabilityIndex]!, score: providerScore });
      }
    }
    for (const { entry, capability, score } of nearMatches) {
      const lead = score === bestScore && bestScore - runnerUp >= 0.02;
      const fieldMatch = field && bestScore >= 0.55 && score + 0.1 / words.length >= bestScore && normalize(capability).includes(field);
      if (lead || fieldMatch) add({ ...entry, capabilities: [capability] }, score, Number(score.toFixed(3)));
    }
  }
  const ordered = [...ranked.values()].sort((a, b) => b.score - a.score);
  const entries = ordered.slice(input.offset, input.offset + input.limit).map(r => r.entry);
  const page = { entries, total: ranked.size, semantic: index.semantic };
  if (input.suggestNames && !input.offset && !input.owner && input.query && !exact && input.kind !== "person" &&
    entries.length < input.limit && !entries.some(e => e.kind === "person")) {
    const names = new Set(rows.flatMap(({ entry }) =>
      entry.target && entry.online !== false && includesKind(entry, input.kind) ? [entry.name] : []));
    for (const match of entries) names.delete(match.name);
    if (names.size && (semantic || names.size <= 24)) {
      const otherNames = [...names];
      if (semantic) otherNames.sort((a, b) => (nameScores.get(b) ?? -1) - (nameScores.get(a) ?? -1));
      return { ...page, otherNames: names.size <= 24 ? otherNames : otherNames.slice(0, input.limit), allNamesShown: names.size <= 24 };
    }
  }
  return page;
}
