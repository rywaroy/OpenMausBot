import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runControlOmb } from "../../scripts/control-omb.ts";
import { agents, members } from "./catalog.mjs";

const root = resolve(process.env.LAB);
const out = join(root, "identity");
const [owner, yaya] = members;
mkdirSync(out);

async function ask([key, , port], name, question) {
  const url = "http://127.0.0.1:" + port;
  const get = async path => (await fetch(url + "/api/" + path)).json();
  const { bots } = await get("bots?messages=0");
  const bot = bots.find(b => b.defaultBot);
  const run = (verb, ...args) => runControlOmb([verb, "--url", url, "--bot", bot.id, ...args]);
  const start = Date.now();
  const { taskId } = await run("send", "--task", "new", "--title", name, "--text", question);
  const { status } = await run("wait", "--task", taskId, "--timeout", "240");
  const { messages } = await get("threads/" + taskId + "/messages");
  const answer = messages.filter(m => m.role === "bot" && m.kind === "text").at(-1)?.text;
  const tools = agents.flatMap(([workspace, id]) => {
    const file = join(root, workspace, id + ".txt.log");
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8").trim().split("\n").map(line => JSON.parse(line)).filter(t => t.at >= start);
  }).sort((a, b) => a.at - b.at);
  writeFileSync(join(out, name + ".json"), JSON.stringify({ taskId, question, status, answer, tools }, null, 2));
  console.log(name, status, answer, tools.map(t => [t.operation, t.identity?.depth, t.identity?.executor.name]));
  assert.equal(status, "settled");
  assert.ok(tools.length);
  for (const { identity } of tools) {
    assert.equal(identity.user.email, key + "@local.test");
    if (identity.depth === 1) assert.equal(identity.caller.agentId, bot.id);
    else assert.ok(tools.some(t => t.identity.traceId === identity.traceId && t.identity.depth === identity.depth - 1 &&
      t.identity.executor.agentId === identity.caller.agentId && t.identity.executor.workspaceId === identity.caller.workspaceId));
  }
  return { answer, tools };
}

const write = await ask(yaya, "submit", "帮我提交今天的日报，星河项目完成了登录页面联调，暂时没有阻塞。请写入一次并回查。");
assert.deepEqual(write.tools.map(t => t.operation), ["read", "append", "read"]);
assert.equal(new Set(write.tools.map(t => t.identity.traceId)).size, 1);
const records = readFileSync(join(root, "office/reports.txt"), "utf8").trim().split("\n");
const entries = records.filter(line => line.includes("星河项目"));
assert.equal(entries.length, 1);
const entry = JSON.parse(entries[0]);
assert.equal(entry.提交人, "丫丫");
assert.match(entry.正文, /登录.*联调/);
assert.doesNotMatch(entry.正文, /提交人/);
const read = await ask(owner, "lookup", "帮我看看丫丫今天的日报。");
assert.match(read.answer, /星河/);
assert.match(read.answer, /登录.*联调/);
assert.ok(read.tools.every(t => t.operation === "read" && t.identity.traceId !== write.tools[0].identity.traceId));
const chain = await ask(yaya, "delegation", "请让设备台账负责查清云杉园区北门门禁读卡器的维修班组、值班人和报修分机，缺少的资料由它自行找其他协作者补齐，一次汇总给我。");
assert.match(chain.answer, /方晴/);
assert.match(chain.answer, /2681/);
assert.ok(chain.tools.some(t => t.identity.depth > 1 && t.identity.caller.workspaceId !== t.identity.executor.workspaceId));
