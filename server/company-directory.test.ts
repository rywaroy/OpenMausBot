import { createDirectoryTurn } from "./directory-turn.ts";
import { expect, it, vi } from "vitest";
import { directoryQuery, type DirectoryEntry } from "../shared/company-directory.ts";
import { directoryHint, searchLocal } from "./company-directory.ts";
import { localIndex } from "./directory-sync.ts";
import { embed } from "./directory-embedding.ts";

vi.mock("./directory-embedding.ts", () => ({
  dimension: 2, embeddingVersion: "fixture", embed: vi.fn(async () => Float32Array.of(1, 0)),
}));

it("suggests a unique public name only when the subject and a distinct field match locally", () => {
  const entry: DirectoryEntry = { kind: "agent", target: "remote-workspace-a", name: "Library records", capabilities: ["Book loans and due dates"] };
  const other = { ...entry, name: "Library events", capabilities: ["Workshop venues"], target: "remote-workspace-b" };
  const rows = [{ entry }, { entry: other }];
  const saved = new Set<string>();
  expect(directoryHint(rows, saved, "Library loans?")).toBe("Library records");
  expect(directoryHint(rows, saved, "Library")).toBeUndefined();
  expect(directoryHint(rows, saved, "Library loans, venues")).toBeUndefined();
  saved.add(entry.target!);
  expect(directoryHint(rows, saved, "Library loans?")).toBeUndefined();
  expect(embed).not.toHaveBeenCalled();
});

it("syncs changes without sending the query and prioritizes saved agents only among relevant providers", async () => {
  const rows = new Map<string, { entry: DirectoryEntry; vectors: string[] }>();
  function add(key: string, name: string, score: number) {
    const vector = Float32Array.of(score, Math.sqrt(1 - score * score));
    rows.set(key, {
      entry: { kind: "company", name, target: "remote-company-" + key, capabilities: [name] },
      vectors: [Buffer.from(vector.buffer).toString("base64")],
    });
  }
  add("a", "Travel costs", 0.81);
  add("b", "Expenses", 0.8);
  add("c", "Booking", 0.3);
  const fetchIndex = vi.fn(async (_version: string, keys?: string[]) => keys
    ? keys.map(key => ({ key, ...rows.get(key) }))
    : { version: rows.has("d") ? "v2" : "v1", model: "fixture", keys: [...rows.keys()] });
  const index = localIndex(undefined, { origin: "test", cookie: "session" }, fetchIndex);
  await index.refresh();
  expect(fetchIndex).toHaveBeenCalledTimes(2);
  const search = async (query: string) => (await searchLocal(index, directoryQuery.parse({ query }))).entries.map(e => e.name);
  expect(await search("Expenses")).toEqual(["Expenses"]);
  expect(embed).not.toHaveBeenCalled();
  const exact = await searchLocal(index, { ...directoryQuery.parse({ query: "Travel costs" }), suggestNames: true });
  expect(exact.otherNames).toBeUndefined();
  const result = await searchLocal(index, { ...directoryQuery.parse({ query: "missing" }), suggestNames: true });
  expect(result.otherNames).toEqual(["Booking"]);
  index.pin("remote-company-c", true);
  expect(await search("酒店住宿标准")).toEqual(["Travel costs", "Expenses"]);
  index.pin("remote-company-b", true);
  expect(await search("酒店住宿标准")).toEqual(["Expenses", "Travel costs"]);
  expect(fetchIndex).toHaveBeenCalledTimes(2);
  rows.delete("a");
  add("d", "New policy", 0.95);
  await index.refresh();
  expect(fetchIndex).toHaveBeenLastCalledWith("v2", ["d"]);
  expect(await search("酒店住宿标准")).toEqual(["New policy", "Expenses"]);
});

it("finds a literal field in a longer query even when its record name is unknown", async () => {
  const rows = new Map([["a", {
    entry: { kind: "agent" as const, name: "Archive", capabilities: ["按名称查所属中心编号"] },
    vectors: Float32Array.of(0.32, 0.95),
  }]]);
  const query = directoryQuery.parse({ query: "松林 中心编号 是多少", semantic: true });
  const result = await searchLocal({ rows, semantic: true, saved: new Set() }, query);
  expect(result.entries.map(entry => entry.name)).toEqual(["Archive"]);
});

it("reuses a directory lookup within one turn and keeps ownership filters separate", async () => {
  const turn = createDirectoryTurn();
  const entry: DirectoryEntry = { name: "Archive", kind: "agent", target: "remote-workspace-0123456789", capabilities: ["Search"] };
  const lookup = vi.fn(async () => ({ entries: [entry], total: 1, semantic: true }));
  const input = directoryQuery.parse({ query: "Search archive", semantic: true });
  const first = await turn.search(input, lookup);
  expect(first.entries[0]?.target).toBe("@d-01234567");
  expect(turn.targets.get("@d-01234567")).toBe(entry.target);
  const again = await turn.search({ ...input, query: "search  ARCHIVE" }, lookup);
  expect(again.reused).toBe(true);
  const rephrased = await turn.search({ ...input, query: "Archive search" }, lookup);
  expect(rephrased).toMatchObject({ reused: false, repeated: true });
  await turn.search({ ...input, owner: "ada@example.test" }, lookup);
  await createDirectoryTurn().search(input, lookup);
  expect(lookup).toHaveBeenCalledTimes(4);
});
