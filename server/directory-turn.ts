import { canonicalTarget, isPublished, type DirectoryEntry, type DirectoryQuery } from "../shared/company-directory.ts";
import type { WorkspaceLink } from "./workspace-link.ts";

export function privateSource(description: string | undefined) {
  return /私有|私人|仅本人|仅自己|\bprivate\b|\bowner[ -]only\b/i.test(description ?? "");
}

export function createDirectoryTurn() {
  const targets = new Map<string, string>();
  const shown = new Set<string>();
  const results = new Map<string, ReturnType<WorkspaceLink["search"]>>();
  function alias(target: string) {
    const id = "@d-" + canonicalTarget(target).replace(/^remote-workspace-/, "").slice(0, 8);
    if (targets.has(id) && targets.get(id) !== target) return target;
    targets.set(id, target);
    return id;
  }
  function present(entry: DirectoryEntry) {
    return isPublished(entry) ? { ...entry, target: alias(entry.target!) } : entry;
  }
  return {
    alias, present, targets,
    async search(input: DirectoryQuery, lookup: () => ReturnType<WorkspaceLink["search"]>) {
      const key = JSON.stringify({ ...input, query: input.query.normalize("NFKC").toLowerCase().replace(/\s+/g, " ") });
      const previous = results.get(key);
      const pending = previous ?? lookup();
      results.set(key, pending);
      const page = await pending;
      const keys = page.entries.map(e => JSON.stringify([e.target, e.capabilities, e.online]));
      const repeated = keys.length > 0 && page.entries.every(isPublished) && keys.every(k => shown.has(k));
      for (const key of keys) shown.add(key);
      return { ...page, entries: page.entries.map(present), reused: !!previous, repeated };
    },
  };
}
