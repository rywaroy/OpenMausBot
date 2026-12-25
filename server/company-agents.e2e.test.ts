import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import { loadEnvironmentId } from "./environment.ts";
import { sessionCookieName } from "./request-auth.ts";
import { SessionRegistry } from "./sessions.ts";
import { startFakeHttpMcp } from "./testing/fake-http-mcp-server.ts";
import { hostTimeout } from "./testing/host-timeout.ts";

it("discovers a published service, returns a private lookup to the Personal Agent and rechecks access on each call", async ({ onTestFinished }) => {
  const docs = await startFakeHttpMcp({ pageSize: 1, tools: [{ name: "edit" }, { name: "search", annotations: { readOnlyHint: true } }] });
  onTestFinished(() => docs.close());
  const email = "ada@example.test";
  let token = "";
  const service = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, undefined, [], undefined, undefined, (config, dir) => {
    config.signIn = { members: [email] };
    config.mcpServers = { docs: { type: "http", url: docs.url, headers: {}, enabled: true } };
    const routes = join(dir, "routes.json");
    writeFileSync(routes, JSON.stringify({ "remote execution recorded": "HANDBOOK-RESULT" }));
    config.instances.claude.environment = { FAKE_CLAUDE_TEXT_ROUTES: routes };
    const sessions = new SessionRegistry({ file: join(dir, "sessions.json"), emailScopes: () => ["client"] });
    token = sessions.issue({ companyLink: true, email, label: "Employee", scopes: ["client"] }).token;
    sessions.close();
  });
  onTestFinished(() => service.close());
  const { url: origin, dataDir } = service.info;
  const cookie = sessionCookieName(Number(new URL(origin).port), loadEnvironmentId(dataDir)) + "=" + token;
  const { bot } = await runControlOmb(["new-bot", "--name", "Handbook", "--url", origin]) as { bot: { id: string; activeTaskId: string } };
  const published = { botId: bot.id, capabilities: ["Search handbook"], lookup: { server: "docs", tool: "search" } };
  writeFileSync(join(dataDir, "company-services.json"), JSON.stringify([published]));
  const endpoint = origin + "/api/company/agents";
  const headers = { origin, cookie, "content-type": "application/json" };
  const directory = await fetch(endpoint, { headers });
  expect(await directory.json()).toEqual({ agents: [{ id: bot.id, name: "Handbook", capabilities: published.capabilities }] });
  expect((await fetch(origin + "/api/bots", { headers })).status).toBe(401);
  expect((await fetch(endpoint)).status).toBe(403);
  const local = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, { scripted: true }, [], undefined, undefined, (_, dir) => {
    writeFileSync(join(dir, "company-link.json"), JSON.stringify({ origin, cookie }), { mode: 0o600 });
  });
  onTestFinished(() => local.close());
  const { url } = local.info;
  const { bot: other } = await runControlOmb(["new-bot", "--name", "Other", "--url", url]) as { bot: { id: string; activeTaskId: string } };
  const { bots } = await (await fetch(url + "/api/bots?messages=0")).json() as { bots: { id: string; threadId: string; defaultBot?: unknown }[] };
  const owner = bots.find(b => b.defaultBot)!;
  const plan = join(local.info.dataDir, "room-plan.json");
  const question = "How many leave days?";
  const steps = [{ tool: "list_bots", arguments: {} },
    { arguments: { bot_ids: ["remote-company-" + bot.id], message: question } }];
  writeFileSync(plan, JSON.stringify({
    [owner.id]: { script: [
      { key: "ask", match: ["LOOKUP-JOB"], steps, reply: "Looking it up." },
      { key: "finish", match: ["HANDBOOK-RESULT"], reply: "LOOKUP-FINAL" },
    ] },
    [other.id]: { steps: [steps[0], { ...steps[1], expectError: true }], reply: "LOOKUP-REFUSED" },
  }));
  const send = async (id: string, threadId: string) => {
    const sent = await fetch(url + "/api/bots/" + id + "/messages", { method: "POST",
      headers: { origin: url, "content-type": "application/json" }, body: JSON.stringify({ text: "LOOKUP-JOB", threadId }) });
    expect(sent.status, await sent.text()).toBeLessThan(300);
  };
  const history = async (base: string, id: string) => {
    const response = await fetch(base + "/api/threads/" + id + "/messages");
    expect(response.status).toBe(200);
    return response.text();
  };
  await send(owner.id, owner.threadId);
  await expect.poll(() => history(url, owner.threadId), { timeout: hostTimeout(15_000) }).toContain("LOOKUP-FINAL");
  expect(readFileSync(plan + ".evidence.jsonl", "utf8")).toContain("Search handbook");
  await send(other.id, other.activeTaskId);
  await expect.poll(() => history(url, other.activeTaskId), { timeout: hostTimeout(15_000) }).toContain("LOOKUP-REFUSED");
  const otherTurn = readFileSync(plan + ".evidence.jsonl", "utf8").split("\n").find(line => line && JSON.parse(line).botId === other.id);
  expect(otherTurn).toContain("Only the Personal Agent");
  expect(otherTurn).not.toContain("Search handbook");
  expect(docs.calls).toEqual([{ name: "search", arguments: { query: question } }]);
  expect(await history(origin, bot.activeTaskId)).not.toContain(question);
  const ask = () => fetch(endpoint, { method: "POST", headers, body: JSON.stringify({ botId: bot.id, message: question }) });
  docs.setTools([{ name: "search", annotations: { readOnlyHint: false } }]);
  expect((await ask()).status).toBe(403);
  const changed = await fetch(origin + "/api/bots/" + bot.id, { method: "PATCH", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ visibility: "admins" }) });
  expect(changed.status).toBe(200);
  expect((await ask()).status).toBe(404);
  expect(docs.calls).toHaveLength(1);
}, hostTimeout(60_000));

it("prepares an invitation in a bot turn and negotiates it across two private computers", async ({ onTestFinished }) => {
  const contacts = [{ name: "Ada", email: "ada@example.test" }, { name: "小明", email: "ming@example.test" }];
  const tokens: string[] = [];
  const service = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, undefined, [], undefined, undefined, (config, dir) => {
    config.signIn = { members: contacts.map(c => c.email) };
    writeFileSync(join(dir, "company-people.json"), JSON.stringify(contacts));
    writeFileSync(join(dir, "company-services.json"), "[]");
    const sessions = new SessionRegistry({ file: join(dir, "sessions.json"), emailScopes: () => ["client"] });
    for (const c of contacts) tokens.push(sessions.issue({ companyLink: "people", email: c.email, label: c.name, scopes: ["client"] }).token);
    sessions.close();
  });
  onTestFinished(() => service.close());
  const { url: origin, dataDir } = service.info;
  const computers = await Promise.all(tokens.map(async token => {
    const cookie = sessionCookieName(Number(new URL(origin).port), loadEnvironmentId(dataDir)) + "=" + token;
    const app = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, { scripted: true }, [], undefined, undefined, (_, dir) => {
      writeFileSync(join(dir, "company-link.json"), JSON.stringify({ origin, cookie, people: true }));
    });
    onTestFinished(() => app.close());
    const { url } = app.info;
    const { bots } = await (await fetch(url + "/api/bots?messages=0")).json() as { bots: { id: string; threadId: string; defaultBot?: boolean }[] };
    const bot = bots.find(b => b.defaultBot)!;
    const path = url + "/api/bots/" + bot.id;
    const post = (body: object) => ({ method: "POST", headers: { origin: url, "content-type": "application/json" }, body: JSON.stringify(body) });
    return { bot, dir: app.info.dataDir, send: () => fetch(path + "/messages", post({ threadId: bot.threadId, text: "Lunch" })),
      async agenda(body?: object) {
        const res = await fetch(path + "/personal-plans", body && post(body));
        expect(res.status, await res.clone().text()).toBe(200);
        return await res.json() as import("../shared/personal-plans.ts").Agenda;
      } };
  }));
  const ada = computers[0]!, ming = computers[1]!;
  const slot = { start: Date.now() + 86400000, minutes: 60, place: "Cafe" };
  const to = contacts[1]!.email;
  writeFileSync(join(ada.dir, "room-plan.json"), JSON.stringify({ [ada.bot.id]: { steps: [
    { tool: "plan_meeting", arguments: {} },
    { tool: "plan_meeting", arguments: { to, title: "Lunch", ...slot, start: new Date(slot.start).toISOString() } },
  ], reply: "Review" } }));
  expect((await ada.send()).ok).toBe(true);
  await expect.poll(async () => (await ada.agenda()).draft, { timeout: hostTimeout(15_000) }).toEqual({ to, title: "Lunch", slot });
  expect((await ming.agenda()).items).toHaveLength(0);
  await ming.agenda({ kind: "block", title: "Private", slot });
  const { items } = await ada.agenda({ kind: "invite", to, title: "Lunch", slots: [slot] });
  const id = items[0]!.id;
  const later = { ...slot, start: slot.start + 3600000 };
  await ming.agenda({ kind: "offer", id, revision: 1, slot: later });
  const booked = await ada.agenda({ kind: "confirm", id, revision: 2 });
  expect(booked.items[0]?.booked).toEqual(later);
  expect(booked.privateEntries).toEqual([]);
  expect((await ming.agenda()).items[0]?.booked).toEqual(later);
  expect(readFileSync(join(dataDir, "company-conversations.json"), "utf8")).not.toContain("Private");
  await ming.agenda({ kind: "cancel", id, revision: 3 });
  expect((await ada.agenda()).items[0]?.booked).toBeUndefined();
}, 60000);
