import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { agents, local, members } from "./catalog.mjs";

const root = resolve(process.env.LAB);
const set = process.argv.includes("--precision") ? "precision" : process.argv.includes("--verify") ? "verification" : process.argv.includes("--reruns") ? "reruns" : "results";
const folder = join(root, set);
const names = new Map([...agents, local].map(([, key, name]) => [key, name]));
const colleagues = existsSync(join(root, "shared.json")) ? members.slice(1) : [];
const sharedReads = [];
for (const [key, displayName] of colleagues) {
  const name = process.argv.includes("--namesakes") ? key + "@local.test" : displayName;
  names.set(key, name);
  const log = join(root, key, "notes.txt.log");
  if (!existsSync(log)) continue;
  for (const line of readFileSync(log, "utf8").trim().split("\n")) sharedReads.push({ name, ...JSON.parse(line) });
}
const rows = [];
for (const file of readdirSync(folder).filter(f => f.endsWith(".json")).sort()) {
  const r = JSON.parse(readFileSync(join(folder, file)));
  const calls = r.activity.flatMap(a => a.trace.filter(e => e.event === "execute"));
  const last = r.turns.at(-1);
  const reads = sharedReads.filter(t => t.at >= r.at && t.at <= last?.at);
  const visited = [...r.local, ...calls.map(c => c.agent), ...reads.map(t => t.name)];
  const lookup = r.events.filter(e => e.name.endsWith("__search_directory"));
  const listed = r.events.some(e => e.name.endsWith("__list_bots"));
  const expected = r.expected.split(" ").filter(k => k && k !== "private").map(k => names.get(k));
  const same = expected.every(n => visited.includes(n)) && visited.every(n => expected.includes(n));
  const direct = !lookup.length && !listed;
  const noDelegation = !r.events.some(e => e.name.endsWith("__coordinate_bots") || e.name.endsWith("__use_capability"));
  let route = same && !r.jobs.some(job => job.status === "failed");
  if (r.expected === "private") route &&= noDelegation && lookup.length > 0;
  else if (!expected.length) route &&= noDelegation && direct;
  else if (/^(?:[BC]|I0[78]|I1[456])/.test(r.code)) route &&= direct;
  else if (/^(?:D|I09|I1[0-3])/.test(r.code)) route &&= lookup.length > 0;
  for (const [team, key, name] of [...agents, local]) {
    const path = join(root, team, key + ".txt.log");
    const log = existsSync(path) ? path : join(root, key + ".txt.log");
    if (!visited.includes(name) || !existsSync(log)) continue;
    for (const line of readFileSync(log, "utf8").trim().split("\n")) {
      const { operation, at } = JSON.parse(line);
      if (at >= r.at && at <= last?.at) reads.push({ name, operation, at });
    }
  }
  reads.sort((a, b) => a.at - b.at);
  const writes = reads.filter(r => r.operation === "append");
  const extra = visited.filter(name => !expected.includes(name));
  const repeated = visited.length - new Set(visited).size;
  const verified = writes.filter(write => reads.some(read =>
    read.name === write.name && read.operation === "read" && read.at > write.at));
  rows.push({ ...r, expectedNames: expected, route, visited, reads, extra, repeated,
    failedTools: r.events.filter(e => e.ok === false).length, writes: writes.length,
    readAfterWrite: verified.length, readback: calls.flatMap(c => c.readback ? [c.readback] : []),
    elapsedMs: last ? last.at - r.at : null, searches: lookup.length, response: last?.text ?? "" });
}
const main = rows.filter(r => /^[A-G]/.test(r.code));
console.log("Conversations", main.length, "settled", main.filter(r => r.status === "settled").length,
  "route matched", main.filter(r => r.route).length, "route review", main.filter(r => !r.route).map(r => r.code));
console.log("All conversations", rows.length, "route review", rows.filter(r => !r.route).map(r => r.code),
  "extra visits", rows.flatMap(r => r.extra).length, "repeat visits", rows.reduce((sum, r) => sum + r.repeated, 0));
writeFileSync(join(root, set === "results" ? "summary.json" : set + ".json"), JSON.stringify(rows, null, 2));
