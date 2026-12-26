import { existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { resolve, join } from "node:path";
import { runControlOmb } from "../../scripts/control-omb.ts";
import { cases, followups, expanded } from "./cases.mjs";
import { runner } from "./catalog.mjs";

const root = resolve(process.env.LAB);
const url = "http://127.0.0.1:" + runner[2];
const get = async path => (await fetch(url + "/api/" + path)).json();
const { bots } = await get("bots?messages=0");
const id = bots.find(b => b.defaultBot).id;
const db = new DatabaseSync(join(root, runner[0], "runtime.db"), { readOnly: true });
const out = join(root, "results");
mkdirSync(out, { recursive: true });
const cli = (verb, ...args) => runControlOmb([verb, "--url", url, "--bot", id, ...args]);

async function measure([code, question, expected, criterion]) {
  const dest = join(out, code + ".json");
  if (existsSync(dest)) return;
  const receipt = join(out, code + ".sent");
  const send = existsSync(receipt) ? JSON.parse(readFileSync(receipt)) :
    await cli("send", "--task", "new", "--title", code + " · " + question.slice(0, 23), "--text", question);
  writeFileSync(receipt, JSON.stringify(send));
  const { taskId, at } = send;
  console.log("start", code, taskId);
  const wait = () => cli("wait", "--task", taskId, "--timeout", "240");
  let { status } = await wait();
  if (status === "needs-user") {
    await new Promise(resolve => setTimeout(resolve, 10000));
    ({ status } = await wait());
  }
  const { messages } = await get("threads/" + taskId + "/messages");
  const jobs = db.prepare("SELECT root_id, assignee_bot_id, status, parent_id FROM assignments WHERE root_id IN (SELECT root_id FROM assignments WHERE requester_thread_id=?) ORDER BY created_at").all(taskId);
  const activity = (await get("directory/activity")).filter(a => jobs.some(j => j.root_id === a.task)).reverse();
  const local = jobs.filter(j => j.parent_id).map(j => bots.find(b => b.id === j.assignee_bot_id)?.name).filter(Boolean);
  const events = messages.filter(m => m.tool?.name.startsWith("mcp__")).map(m => ({
    at: m.at, name: m.tool.name, input: m.tool.input, ok: m.tool.ok,
  }));
  const turns = messages.filter(m => m.role === "bot" && m.kind === "text").map(m => ({ at: m.at, text: m.text }));
  const result = { code, question, expected, criterion, taskId, at, status, turns, local, events, activity, jobs };
  writeFileSync(dest, JSON.stringify(result, null, 2));
  console.log("done", code, status, turns.at(-1)?.text.slice(0, 72).replaceAll("\n", " "), activity.length);
}
async function batch(queue, parallel = 4) {
  const worker = async () => {
    while (queue.length) await measure(queue.shift());
  };
  await Promise.all(Array.from({ length: parallel }, worker));
}
for (const group of ["ABC", "D", "E", "F", "G"]) {
  await batch(cases.filter(([code]) => group.includes(code[0])), group === "G" ? 1 : 4);
}
if (process.argv.includes("--followups")) await batch([...followups], 1);
if (process.argv.includes("--expanded")) {
  for (const group of ["I", "J", "K", "L"]) {
    await batch(expanded.filter(([code]) => code.startsWith(group)), group === "L" ? 1 : 4);
  }
}
db.close();
