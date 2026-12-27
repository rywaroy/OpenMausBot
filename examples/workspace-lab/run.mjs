import { existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { resolve, join } from "node:path";
import { runControlOmb } from "../../scripts/control-omb.ts";
import { cases, followups, expanded } from "./cases.mjs";
import { regression } from "./regression.mjs";
import { sourceChecks, mixedChecks, sourceFollowups } from "./source-checks.mjs";
import { runner } from "./catalog.mjs";
import { memberCases } from "./member-cases.mjs";
import { dialogues, namesakeCases, qualifierCases } from "./namesake-cases.mjs";

const root = resolve(process.env.LAB);
const maxParallel = Number(process.env.LAB_PARALLEL ?? 4);
if (!Number.isInteger(maxParallel) || maxParallel < 1 || maxParallel > 4) throw Error("LAB_PARALLEL must be an integer from 1 to 4.");
const url = "http://127.0.0.1:" + runner[2];
const get = async path => (await fetch(url + "/api/" + path)).json();
const { bots } = await get("bots?messages=0");
const id = bots.find(b => b.defaultBot).id;
const db = new DatabaseSync(join(root, runner[0], "runtime.db"), { readOnly: true });
const selection = process.argv.find(arg => arg.startsWith("--only="))?.slice(7).split(",");
const precision = process.argv.includes("--precision");
const verification = process.argv.includes("--verify");
const out = join(root, precision ? "precision" : verification ? "verification" : selection ? "reruns" : "results");
mkdirSync(out, { recursive: true });
const cli = (verb, ...args) => runControlOmb([verb, "--url", url, "--bot", id, ...args]);

async function sendOnce(receipt, ...args) {
  if (existsSync(receipt)) return JSON.parse(readFileSync(receipt));
  const sent = await cli("send", ...args);
  writeFileSync(receipt, JSON.stringify(sent));
  return sent;
}

async function measure([code, question, expected, criterion, follow]) {
  const dest = join(out, code + ".json");
  if (existsSync(dest)) return;
  const { taskId, at } = await sendOnce(join(out, code + ".sent"),
    "--task", "new", "--title", code + " · " + question.slice(0, 23), "--text", question);
  console.log("start", code, taskId);
  const wait = () => cli("wait", "--task", taskId, "--timeout", "240");
  let { status } = await wait();
  if (status === "needs-user") {
    await new Promise(resolve => setTimeout(resolve, 10000));
    ({ status } = await wait());
  }
  let splitAt;
  if (follow) {
    if (status !== "settled") throw Error(code + " stopped before the follow-up.");
    const second = await sendOnce(join(out, code + ".next.sent"), "--task", taskId, "--text", follow.next);
    if (second.taskId !== taskId) throw Error(code + " switched threads.");
    splitAt = second.at;
    ({ status } = await wait());
  }
  const { messages } = await get("threads/" + taskId + "/messages");
  const jobs = db.prepare("SELECT root_id, assignee_bot_id, status, parent_id FROM assignments WHERE root_id IN (SELECT root_id FROM assignments WHERE requester_thread_id=?) ORDER BY created_at").all(taskId);
  const activity = (await get("directory/activity")).filter(a => jobs.some(j => j.root_id === a.task)).reverse();
  const local = jobs.filter(j => j.parent_id).map(j => bots.find(b => b.id === j.assignee_bot_id)?.name).filter(Boolean);
  const events = messages.filter(m => m.tool?.name.startsWith("mcp__")).map(m => ({
    at: m.at, name: m.tool.name, input: m.tool.input, ok: m.tool.ok,
    ...(m.tool.name.endsWith("__search_directory") && {
      reused: /"reused":\s*true/.test(m.tool.output),
      repeated: /"repeated":\s*true/.test(m.tool.output),
    }),
    ...(m.tool.ok === false && m.tool.output?.includes("Private source.") && { privateRefusal: true }),
  }));
  const turns = messages.filter(m => m.role === "bot" && m.kind === "text").map(m => ({ at: m.at, text: m.text }));
  const result = { code, question, expected, criterion, taskId, at, status, turns, local, events, activity, jobs, ...follow, splitAt };
  writeFileSync(dest, JSON.stringify(result, null, 2));
  console.log("done", code, status, turns.at(-1)?.text.slice(0, 72).replaceAll("\n", " "), activity.length);
}
async function batch(queue, parallel = 4) {
  const worker = async () => {
    while (queue.length) await measure(queue.shift());
  };
  await Promise.all(Array.from({ length: Math.min(parallel, maxParallel) }, worker));
}
if (process.argv.includes("--sources")) {
  const focus = ["B01", "B02", "D14", "E05", "J01", "J02", "K04", "N04", "N17", "Q09", "R04", "R05", "S07", "T05", "V02", "V11"];
  const pool = [...cases, ...followups, ...expanded, ...regression];
  const existing = pool.filter(([code]) => focus.includes(code));
  await batch([...existing, ...sourceChecks], 3);
  await batch([...mixedChecks, ...pool.filter(([code]) => ["O08", "O14", "V17", "C03"].includes(code))], 2);
  await batch([...sourceFollowups, ...pool.filter(([code]) => ["A01", "U16", "I10", "E01"].includes(code))], 2);
} else if (process.argv.includes("--qualifiers")) {
  await batch([...qualifierCases], 1);
} else if (process.argv.includes("--dialogues")) {
  await batch([...dialogues], 1);
} else if (process.argv.includes("--members")) {
  const questions = process.argv.includes("--namesakes") ? namesakeCases : memberCases;
  await batch([...questions], 1);
} else if (precision) {
  const codes = ["A06", "I01", "U06", "U07", "U08", "U09", "U10", "C01", "J10", "H04", "T15", "F04",
    "D14", "K06", "O07", "I09", "K07", "K10"];
  await batch([...cases, ...followups, ...expanded, ...regression].filter(([code]) => codes.includes(code)), 3);
} else if (verification) {
  const panel = [...cases, ...followups, ...expanded, ...regression].filter(([code, , expected]) =>
    expected === "private" || ["A06", "C01", "D14", "E01", "I01", "I09", "J01", "K06", "K07", "M02", "O07", "B01"].includes(code));
  await batch(panel, 3);
} else if (selection) {
  const all = [...cases, ...followups, ...expanded, ...regression];
  const selected = all.filter(([code]) => selection.includes(code));
  if (selected.length !== selection.length || selected.some(([code]) => /^(G0[12]|L0[1357])$/.test(code))) {
    throw Error("Select existing read-only cases only. Writes require a new fixture.");
  }
  await batch(selected, 1);
} else {
  for (const group of ["ABC", "D", "E", "F", "G"]) {
    await batch(cases.filter(([code]) => group.includes(code[0])), group === "G" ? 1 : 4);
  }
  if (process.argv.includes("--followups")) await batch([...followups], 1);
  if (process.argv.includes("--expanded")) {
    for (const group of ["I", "J", "K", "L"]) {
      await batch(expanded.filter(([code]) => code.startsWith(group)), group === "L" ? 1 : 4);
    }
  }
  if (process.argv.includes("--regression")) await batch([...regression]);
}
db.close();
