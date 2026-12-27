import { execFileSync } from "node:child_process";
import { existsSync, globSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deepseekStepUsage } from "../../server/drivers/acp/deepseek-usage.ts";
import { quoteInNote } from "../../server/peer-provenance.ts";
import { members, runner, teams } from "./catalog.mjs";

const root = resolve(process.env.LAB);
const rows = JSON.parse(readFileSync(join(root, "summary.json")));
for (const [file, suffix] of [["reruns.json", "-retry"], ["verification.json", "-verify"], ["precision.json", "-precision"]]) {
  if (existsSync(join(root, file))) {
    for (const row of JSON.parse(readFileSync(join(root, file)))) rows.push({ ...row, code: row.code + suffix });
  }
}
const threads = new Map(rows.map(row => [row.taskId, row.code]));
const personal = new Set(threads.keys());
const byRoot = new Map(rows.flatMap(row => row.jobs.map(job => [job.root_id, row])));
const db = new DatabaseSync(join(root, runner[0], "runtime.db"), { readOnly: true });
const remote = [];
for (const job of db.prepare("SELECT root_id,assignee_thread_id,created_at,finished_at,json_extract(json,'$.brief') AS brief FROM assignments WHERE parent_id IS NOT NULL").all()) {
  const row = byRoot.get(job.root_id);
  if (!row) continue;
  if (job.assignee_thread_id.startsWith("remote-")) remote.push({ ...job, row });
  else threads.set(job.assignee_thread_id, row.code);
}
db.close();

const calls = [];
const decisions = new Map();
const unmatched = [];
const start = Math.min(...rows.map(r => r.at));
const colleagues = existsSync(join(root, "shared.json")) ? members.slice(1) : [];
for (const [workspace] of [runner, ...teams, ...colleagues]) {
  const member = colleagues.some(([key]) => key === workspace);
  const logs = globSync(join(root, workspace, ".dsh/sessions/*/*/session.v4.jsonl.zstd"));
  for (let i = 0; i < logs.length; i += 24) {
    const batch = execFileSync("zstd", ["-dc", ...logs.slice(i, i + 24)], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    let session, code, provider, seeded, scope;
    for (const line of batch.trim().split("\n")) {
      const event = JSON.parse(line);
      if (event.type === "session") {
        session = event;
        scope = false;
        seeded = event.isSeeded;
        code = workspace === runner[0] ? threads.get(basename(session.cwd)) : undefined;
        provider = code && personal.has(basename(session.cwd)) ? "personal" : "local";
        if (member) {
          provider = "member";
          code = rows.find(r => r.at <= session.createdAt && session.createdAt <= r.at + r.elapsedMs)?.code;
        }
        continue;
      }
      if (session.createdAt < start) continue;
      if (event.type === "session/end-seed") seeded = false;
      if (seeded) continue;
      if (event.type === "agent/inbox/spliced" && event.data.inserted.length) {
        const prompt = event.data.inserted[0].content[0].text;
        if (workspace === runner[0]) {
          if (prompt.startsWith("Classify one proposed private lookup.")) {
            const { request } = JSON.parse(prompt.split("\n").at(-1));
            const parent = rows.find(r => {
              if (r.at > session.createdAt || r.at + r.elapsedMs < session.createdAt) return false;
              const question = r.next && session.createdAt >= r.splitAt ? r.next : r.question;
              return quoteInNote(question, 20000) === request;
            });
            code = parent?.code;
            provider = "personal";
            scope = true;
          }
          continue;
        }
        if (!prompt.startsWith("You are a text-only decision model")) continue;
        provider = "published";
        const agent = prompt.match(/^Agent: (.+?)\. /m)[1];
        const { message } = JSON.parse(prompt.split("\n").find(line => line.startsWith('{"message":')));
        decisions.set(session.id, { agent, message, started: session.createdAt, output: [] });
      }
      const usage = deepseekStepUsage(event);
      if (!usage || workspace !== runner[0] && !member && provider !== "published") continue;
      const item = { code, workspace, provider, ...(scope && { scope: true }), session: session.id, time: event.time, ...usage };
      if (provider === "published") {
        const parts = event.data.message.content.filter(part => part.type === "text");
        decisions.get(session.id).output.push(...parts.map(part => part.text));
      }
      calls.push(item);
    }
  }
}
const parents = new Map();
for (const step of [...decisions.values()].sort((a, b) => a.started - b.started)) {
  const active = remote.filter(j => j.created_at <= step.started && j.finished_at >= step.started);
  const direct = active.filter(j => j.brief === step.message || step.message.startsWith(j.brief + "\nCompletion criteria: "));
  const candidates = direct.length ? direct : active.filter(j => j.row.visited.includes(step.agent));
  const codes = new Set(candidates.map(j => j.row.code));
  if (codes.size > 1) {
    const requested = JSON.stringify(step.message);
    const matches = [...codes].filter(code => parents.get(code)?.some(text => text.includes(requested)));
    if (matches.length === 1) step.code = matches[0];
  } else if (codes.size === 1) step.code = [...codes][0];
  if (step.code) parents.set(step.code, [...(parents.get(step.code) ?? []), ...step.output]);
}
for (const item of calls) {
  if (item.provider === "published") item.code = decisions.get(item.session).code;
  if (!item.code) unmatched.push(item);
}
const totals = {};
for (const row of rows) {
  const steps = calls.filter(c => c.code === row.code);
  const sum = field => steps.reduce((n, step) => n + step[field], 0);
  const count = provider => steps.filter(c => c.provider === provider).length;
  totals[row.code] = { calls: steps.length, personal: count("personal"), local: count("local"), published: count("published"),
    ...(colleagues.length && { member: count("member") }),
    input: sum("input"), cached: sum("cachedInput"), output: sum("output"), total: sum("input") + sum("output") };
}
writeFileSync(join(root, "tokens.json"), JSON.stringify({ totals, calls: calls.filter(c => c.code), unmatched }, null, 2));
console.log("Recorded steps", calls.length - unmatched.length, "unassigned", unmatched.length, "no personal usage",
  rows.filter(r => !totals[r.code].personal).map(r => r.code), "check published usage",
  rows.filter(r => r.activity.flatMap(a => a.trace.filter(e => e.event === "execute")).length > totals[r.code].published).map(r => r.code));
