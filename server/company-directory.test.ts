import { createDirectoryTurn } from "./directory-turn.ts";
import { expect, it, vi } from "vitest";
import { directoryQuery, type DirectoryEntry } from "../shared/company-directory.ts";
import { directoryHint, searchDirectory, searchLocal } from "./company-directory.ts";
import { localIndex } from "./directory-sync.ts";
import { invocation } from "./peer-exchange.ts";
import { embed } from "./directory-embedding.ts";

vi.mock("./directory-embedding.ts", () => ({
  dimension: 2, embeddingVersion: "fixture", embed: vi.fn(async () => Float32Array.of(1, 0)),
}));

it("accepts a single member lookup without a mode and keeps joint actions explicit", () => {
  const lookup = { target: "@p-abcd", request: "Which books are on loan?" };
  expect(invocation.parse(lookup)).toEqual({ ...lookup, mode: "read" });
  expect(invocation.parse({ ...lookup, mode: "propose" }).mode).toBe("propose");
});

it("suggests a unique public name only when the subject and a distinct field match locally", () => {
  const entry: DirectoryEntry = { kind: "agent", target: "remote-workspace-a", name: "Library records", capabilities: ["Book loans and due dates"] };
  const other = { ...entry, name: "Library events", capabilities: ["Workshop venues"], target: "remote-workspace-b" };
  const rows = [{ entry }, { entry: other }];
  const saved = new Set<string>();
  expect(directoryHint(rows, saved, "Library loans and parking?")).toEqual({ name: "Library records", matched: ["library", "loans", "and"] });
  expect(directoryHint(rows, saved, "Library")).toBeUndefined();
  expect(directoryHint(rows, saved, "Ada’s records", true)).toMatchObject({ name: entry.name, capability: entry.capabilities[0] });
  expect(directoryHint(rows, saved, "Ada’s Library", true)).toBeUndefined();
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

it("orders search terms by local similarity without turning weak hits into selected providers", async () => {
  const rows = new Map(([["Studio", 0.24], ["Workshop", 0.52], ["Theatre", 0.49]] as const).map(([name, score]) => [
    name, {
      entry: { name, kind: "agent" as const, capabilities: ["Reservations"], target: "remote-workspace-" + name },
      vectors: Float32Array.of(score, Math.sqrt(1 - score ** 2)),
    },
  ]));
  const index = { rows, semantic: true, saved: new Set<string>() };
  const query = directoryQuery.parse({ query: "Practice room" });
  expect(await searchLocal(index, { ...query, suggestNames: true })).toMatchObject({
    entries: [], total: 0, otherNames: ["Workshop", "Theatre", "Studio"], allNamesShown: true,
  });
  expect(await searchLocal(index, query)).not.toHaveProperty("otherNames");
});

it("shows each suggested name once across searches in the same turn", async () => {
  const turn = createDirectoryTurn();
  const query = directoryQuery.parse({ query: "repair" });
  const lookup = async () => ({ entries: [], total: 0, otherNames: ["Workshop", "Studio"] });
  expect((await turn.search(query, lookup)).otherNames).toEqual(["Workshop", "Studio"]);
  const next = await turn.search({ ...query, query: "fix" }, lookup);
  expect(next.otherNames).toBeUndefined();
  expect(next.repeated).toBe(true);
  await turn.search({ ...query, query: "tools" }, async () => ({
    entries: [{ kind: "agent", target: "remote-workspace-tools", name: "Tools", capabilities: ["Lend"] }], total: 1,
  }));
  const more = await turn.search({ ...query, query: "loans" }, async () => ({
    entries: [], total: 0, otherNames: ["Studio", "Tools", "Library"],
  }));
  expect(more.otherNames).toEqual(["Library"]);
  expect(more.repeated).toBe(false);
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

it("keeps a close match for the final field of a compound query", async () => {
  const rows = new Map([
    ["a", { entry: { kind: "agent" as const, name: "Studio", capabilities: ["作品名称"] }, vectors: Float32Array.of(0.56, 0.83) }],
    ["b", { entry: { kind: "agent" as const, name: "Archive", capabilities: ["查询版本编号"] }, vectors: Float32Array.of(0.53, 0.85) }],
  ]);
  const input = directoryQuery.parse({ kind: "capability", query: "作品编号", semantic: true });
  const result = await searchLocal({ rows, semantic: true, saved: new Set() }, { ...input, suggestNames: true });
  expect(result.entries.map(e => e.name)).toEqual(["Studio", "Archive"]);
});

it("surfaces a distinct semantic leader for discovery, keeping tied suggestions as names", async () => {
  const a = { entry: { kind: "agent" as const, name: "Studio", target: "one", capabilities: ["Exhibitions", "Concert hall"] }, vectors: Float32Array.of(0.49, 0.87, 0.48, 0.88) };
  const b = { entry: { kind: "agent" as const, name: "Office", target: "two", capabilities: ["Open hours"] }, vectors: Float32Array.of(0.41, 0.91) };
  const index = { rows: new Map([["a", a], ["b", b]]), semantic: true, saved: new Set<string>() };
  const query = { ...directoryQuery.parse({ kind: "capability", query: "Shows" }), suggestNames: true };
  expect((await searchLocal(index, query)).entries.map(e => e.name)).toEqual(["Studio"]);
  b.vectors[0] = 0.48;
  expect((await searchLocal(index, query)).otherNames).toEqual(["Studio", "Office"]);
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

it("keeps each named owner's shared target available for a joint request", async () => {
  const turn = createDirectoryTurn();
  const grant = (target: string): DirectoryEntry => ({ kind: "agent", name: "Library", target, capabilities: ["Loans"] });
  const first = grant("remote-person-c2Ft.agent-0123456789abcdef");
  const second = grant("remote-person-YWRh.9876543210abcdef");
  const other = grant("remote-person-am8");
  const page = await turn.search(directoryQuery.parse({ query: "Library" }), async () => ({ entries: [other], total: 1 }));
  const otherId = page.entries[0]!.target!;
  expect(turn.personTargets.get(otherId)).toBe(other.target);
  const a = turn.forPerson([{ ...first, kind: "person", target: "remote-person-c2Ft" }, first]);
  const b = turn.forPerson([second]);
  expect(a).toHaveLength(1);
  const sam = a[0]!.target!, ada = b[0]!.target!;
  expect(sam).toMatch(/^@p-/);
  expect(sam).not.toBe(ada);
  expect(turn.forPerson([])).toEqual([]);
  expect(turn.forPerson([first])).toEqual(a);
  expect(turn.personTargets.get(sam)).toBe(first.target);
  expect(turn.personTargets.get(ada)).toBe(second.target);
  expect(turn.personTargets.has(otherId)).toBe(false);
  expect(turn.targets.has(sam)).toBe(false);
  expect(createDirectoryTurn().personTargets.has(sam)).toBe(false);
});

it("matches a named person with fields from that person's visible agents", () => {
  const owner = { name: "Sam Lin", email: "sam@example.test" };
  const other = { name: "Jo", email: "jo@example.test" };
  const entries: DirectoryEntry[] = [
    { kind: "person", name: "Sam Lin", owner, capabilities: [] },
    { kind: "agent", name: "Logs", owner, capabilities: ["Reading progress"] },
    { kind: "agent", name: "Hours", owner: other, capabilities: ["Meeting times"] },
  ];
  const search = (query: string) => searchDirectory(entries, directoryQuery.parse({ kind: "person", query })).entries;
  expect(search("Sam Lin progress")).toEqual([entries[0]]);
  expect(search("Sam Lin times")).toEqual([]);
  expect(search("progress")).toEqual([]);
});

it("issues callable personal targets only for people named in the original request", async () => {
  const owner = { name: "Sam", email: "sam@example.test" };
  const requested: DirectoryEntry = { kind: "agent", name: "Records", owner, target: "remote-person-c2Ft.agent-1", capabilities: ["My records"] };
  const unrelated = { ...requested, owner: { name: "Jo", email: "jo@example.test" }, target: "remote-person-am8.agent-1" };
  const context = { people: [owner], completed: [] };
  const turn = createDirectoryTurn("Sam's records", context);
  const page = await turn.search(directoryQuery.parse({ query: "Records" }), async () => ({ entries: [unrelated, requested], total: 2 }));
  expect(page.entries[0]!.target).toBeUndefined();
  expect(turn.forPerson([unrelated])).toEqual([]);
  const [hit] = turn.forPerson([requested]);
  expect(turn.personTargets.get(hit!.target!)).toBe(requested.target);
  const ambiguous = createDirectoryTurn("Sam's records", { people: [{ name: "Sam" }], completed: [] });
  expect(ambiguous.forPerson([requested])).toEqual([]);
  expect(createDirectoryTurn("Look up records", { people: [], completed: [] }).forPerson([unrelated])).toHaveLength(1);
});
