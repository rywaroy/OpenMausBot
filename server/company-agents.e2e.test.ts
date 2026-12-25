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

it("restricts published capabilities and requires two distinct owner approvals", async ({ onTestFinished }) => {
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
  const clients = tokens.map(token => {
    const cookie = sessionCookieName(Number(new URL(origin).port), loadEnvironmentId(dataDir)) + "=" + token;
    return (body?: object) => fetch(origin + "/api/company/exchanges", {
      method: body ? "POST" : "GET", headers: { cookie, origin, "content-type": "application/json" }, body: JSON.stringify(body),
    });
  });
  const ada = clients[0]!, ming = clients[1]!;
  const mailbox = async (response: Promise<Response>) => await (await response).json() as import("./peer-exchange.ts").Mailbox;
  const id = crypto.randomUUID();
  const request = { id, kind: "invoke", mode: "read", to: contacts[1]!.email, request: "Daily progress" };
  expect((await ada(request)).status).toBe(403);
  await ming({ kind: "publish", grants: [
    { readers: [contacts[0]!.email], description: "Shared progress" },
    { readers: [], description: "Private notes" },
  ] });
  expect((await mailbox(ada())).people[0]!.capabilities).toEqual(["Shared progress"]);
  expect((await ada(request)).status).toBe(200);
  const answer = { kind: "result", id, result: "Delivered 23 items" };
  expect((await ada(answer)).status).toBe(409);
  await ming(answer);
  expect((await mailbox(ada())).items[0]!.result).toBe(answer.result);

  const joint = crypto.randomUUID();
  const offer = { tool: "common", args: {}, options: [{ key: "one", label: "First choice" }] };
  await ada({ ...request, id: joint, mode: "propose", offer });
  await ming({ kind: "select", id: joint, key: "one" });
  const confirm = { kind: "approve", id: joint };
  expect((await mailbox(ada(confirm))).items[1]!.state).toBe("review");
  expect((await ada(confirm)).status).toBe(409);
  expect((await mailbox(ming(confirm))).items[1]!.state).toBe("done");
  expect(readFileSync(join(dataDir, "company-decisions.json"), "utf8")).not.toContain(answer.result);
}, hostTimeout(60_000));
