import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { books, reader, reading } from "./member-cases.mjs";
import { agents, favorites, members, runner, teams } from "./catalog.mjs";
const descriptions = process.env.LAB_DESCRIPTIONS && JSON.parse(readFileSync(process.env.LAB_DESCRIPTIONS));
async function connect(port) {
  const origin = "http://127.0.0.1:" + port;
  async function api(path, method = "GET", body) {
    const result = await fetch(origin + "/api/bots" + path, {
      method, headers: { origin, "content-type": "application/json" }, ...(body && { body: JSON.stringify(body) }),
    });
    if (!result.ok) throw Error(path + " " + result.status);
    return result.json();
  }
  const { bots } = await api("?messages=0");
  return { bots, api };
}
for (const [team, , port] of teams) {
  const { bots, api } = await connect(port);
  for (const [workspace, key, name] of agents) {
    if (workspace !== team) continue;
    const bot = bots.find(b => b.name === name);
    const path = "/" + bot.id + "/publication";
    const settings = await api(path);
    if (settings.enabled && settings.readFirst) continue;
    const { sources, unavailable } = await api(path, "POST", {});
    const skill = sources.find(s => s.skill === key + "-records");
    const tools = sources.filter(s => s.mcp?.server === key);
    if (!skill || unavailable.length || !tools.some(t => t.mcp.tool === "read_records")) throw Error(name);
    const bindings = [skill, ...tools].map(({ id, revision }) => ({ id, revision }));
    await api(path, "PUT", {
      enabled: true, readFirst: tools.find(t => t.mcp.tool === "read_records").id, capabilities: descriptions?.[key] ?? [...new Set([...settings.capabilities, skill.description.slice(0, 100)])], bindings,
    });
    console.log(name, skill.name, tools.map(t => t.mcp.tool));
  }
}
await delay(2500);
for (const [, , port] of [runner, members[0]]) {
  const { bots, api } = await connect(port);
  const dir = "/" + bots.find(b => b.defaultBot).id + "/directory";
  const { entries, semantic } = await api(dir + "?kind=published&limit=40&refresh=1");
  console.log(port, entries.length, semantic);
  for (const key of favorites) {
    const name = agents.find(a => a[1] === key)[2];
    const { target } = entries.find(e => e.name === name);
    await api(dir, "PUT", { target, saved: true });
  }
}

if (process.argv.includes("--members")) {
  for (const [key, , port] of members) {
    if (!books[key]) continue;
    const { bots, api } = await connect(port);
    const path = "/" + bots.find(b => b.name === reader).id + "/sharing";
    const { sources } = await api(path);
    const lookup = sources.find(s => s.mcp?.tool === "read_records");
    const direct = key === "junjie";
    const grant = direct ? lookup : sources.find(s => s.skill === "reading-progress");
    await api(path + "/" + grant.id, "PUT", {
      id: grant.id, name: reader, description: reading, audience: "people", readers: ["owner@local.test"],
      departments: [], approval: false, direct, tools: [lookup.mcp],
    });
  }
  for (const [, , port] of [runner, members[0]]) {
    const { bots, api } = await connect(port);
    const path = "/" + bots.find(b => b.defaultBot).id + "/directory?kind=agent&limit=40&refresh=1";
    for (let attempt = 1; ; attempt++) {
      await delay(1500);
      const { entries } = await api(path);
      const shared = entries.filter(e => e.name === reader);
      if (Object.keys(books).every(key => shared.some(e => e.owner.email === key + "@local.test"))) {
        if (port === runner[2]) writeFileSync(join(process.env.LAB, "shared.json"), JSON.stringify(shared, null, 2));
        break;
      }
      if (attempt === 20) throw Error("Member capabilities were not published.");
    }
  }
}
