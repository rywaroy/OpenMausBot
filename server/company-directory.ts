import type { DirectoryEntry, DirectoryQuery, DirectoryPage } from "../shared/company-directory.ts";

const normalize = (text: string) => text.normalize("NFKC").toLowerCase();

export function searchDirectory(entries: DirectoryEntry[], input: DirectoryQuery): DirectoryPage {
  const { query, kind, owner, offset, limit } = input;
  const words = normalize(query).split(/\s+/).filter(Boolean);
  const matches: { entry: DirectoryEntry; score: number }[] = [];
  for (const row of entries) {
    if (owner && row.owner?.email !== owner) continue;
    if (kind !== "all" && kind !== "capability" && row.kind !== kind) continue;
    if (kind === "capability" && row.kind === "person") continue;
    const name = normalize(row.name);
    const identity = row.owner ? normalize([row.owner.name, row.owner.email, row.owner.department].join(" ")) : "";
    const groups = kind === "capability" ? row.capabilities.map(c => [c]) : [row.capabilities];
    for (const capabilities of groups) {
      const description = row.kind === "person" ? "" : normalize(capabilities.join(" "));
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
      if (score >= 0) matches.push({ entry: { ...row, capabilities }, score });
    }
  }
  if (words.length) matches.sort((a, b) => b.score - a.score);
  return { entries: matches.slice(offset, offset + limit).map(m => m.entry), total: matches.length };
}
