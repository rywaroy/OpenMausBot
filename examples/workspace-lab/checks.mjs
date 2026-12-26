import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { members, teams } from "./catalog.mjs";

const root = process.env.LAB;
const checks = [];
function check(name, actual, expected) {
  checks.push({ name, actual, expected, pass: actual === expected });
}
async function api(port, path, body) {
  const origin = "http://127.0.0.1:" + port;
  const response = await fetch(origin + "/api/bots" + path, {
    method: body ? "PUT" : "GET", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  if (!response.ok) throw Error(response.status + " " + path);
  return response.json();
}

const owner = members[0][2];
let client;
for (const [, name, port] of members) {
  const { bots } = await api(port, "?messages=0");
  const path = "/" + bots.find(b => b.defaultBot).id + "/directory";
  if (port === owner) client = path;
  check(name + "的本地 Agent 数量", bots.length, 1);
  const result = await api(port, path + "?kind=published&limit=40&refresh=1");
  check(name + "可发现的在线公开 Agent 数量", result.entries.filter(e => e.online).length, 20);
  check(name + "的收藏数量", (await api(port, path + "?saved=1")).total, port === owner ? 3 : 0);
}
const list = async () => (await api(owner, client + "?kind=published&refresh=1&limit=40")).entries;
const [first, next] = await Promise.all([0, 10].map(offset => api(owner, client + "?kind=company&limit=10&offset=" + offset)));
check("官方筛选两页去重", new Set([...first.entries, ...next.entries].map(x => x.target)).size, 20);
check("按团队查找", (await api(owner, client + "?owner=office%40local.test&kind=agent")).total, 7);

const office = teams[0][2];
const bot = (await api(office, "?messages=0")).bots.find(b => b.name === "版本公告");
const addr = "/" + bot.id + "/publication";
const before = await api(office, addr);
const target = (await list()).find(x => x.name === bot.name).target;
const { origin, cookie } = JSON.parse(readFileSync(join(root, "owner/company-link.json")));
const pause = () => new Promise(resolve => setTimeout(resolve, 2600));
await api(office, addr, { enabled: false, capabilities: before.capabilities });
try {
  await pause();
  check("撤回后目录数量", (await list()).length, 19);
  const response = await fetch(origin + "/api/directory/agents", {
    method: "POST", headers: { cookie, origin, "content-type": "application/json" },
    body: JSON.stringify({ botId: target.slice("remote-workspace-".length), message: "查询版本号" }),
  });
  check("撤回后旧目标返回状态码", response.status, 404);
} finally {
  await api(office, addr, before);
}
await pause();
const items = await list();
check("重新发布后目录数量", items.length, 20);
check("重新发布标识不变", items.some(x => x.target === target && x.online), true);
check("重新发布保留初始只读工具", (await api(office, addr)).readFirst, before.readFirst);
writeFileSync(join(root, "checks.json"), JSON.stringify(checks, null, 2));
console.log("Checks passed", checks.filter(c => c.pass).length, "/", checks.length);
if (checks.some(c => !c.pass)) process.exitCode = 1;
