import { publishedAlias } from "./directory-turn.ts";
import { directoryQuery } from "../shared/company-directory.ts";
import { connectWorkspace } from "./workspace-link.ts";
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
  const local = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, { scripted: true }, [], undefined, undefined, (config, dir) => {
    const routes = join(dir, "private-scope.json");
    writeFileSync(routes, JSON.stringify({ "INCLUDE-OTHER": "SKIP", "from my own journal": "OWN from my own journal", "LOOKUP-JOB": "OWN my own journal" }));
    config.instances.claude.environment = { ...config.instances.claude.environment, FAKE_CLAUDE_TEXT_ROUTES: routes };
    writeFileSync(join(dir, "company-link.json"), JSON.stringify({ origin, cookie }), { mode: 0o600 });
  });
  onTestFinished(() => local.close());
  const { url } = local.info;
  const { bot: other } = await runControlOmb(["new-bot", "--name", "Other", "--url", url]) as { bot: { id: string; activeTaskId: string } };
  const { bots } = await (await fetch(url + "/api/bots?messages=0")).json() as { bots: { id: string; threadId: string; defaultBot?: unknown }[] };
  const owner = bots.find(b => b.defaultBot)!;
  const marked = await fetch(url + "/api/bots/" + other.id, { method: "PATCH",
    headers: { origin: url, "content-type": "application/json" }, body: JSON.stringify({ description: "Private journal" }) });
  expect(marked.status).toBe(200);
  const plan = join(local.info.dataDir, "room-plan.json");
  const question = "How many leave days?";
  const steps = [{ tool: "search_directory", arguments: { query: "handbook" } },
    { arguments: { bot_ids: ["remote-company-" + bot.id], message: question }, capture: { result: "(HANDBOOK-RESULT)" } }];
  writeFileSync(plan, JSON.stringify({
    [owner.id]: { script: [{ key: "ask", match: ["LOOKUP-JOB"], steps: [
      steps[0],
      { tool: "search_directory", arguments: { query: "HANDBOOK" }, capture: { cached: "(Same search)" } },
      { tool: "search_directory", arguments: { kind: "person", query: "Robin" } },
      { arguments: { bot_ids: [other.id], message: "Look it up in my private journal" }, expectError: true, capture: { scope: "(another person)" } },
      { arguments: { bot_ids: ["@d-" + other.id.slice(0, 8)], message: "Look it up in my private journal" }, expectError: true, capture: { repeat: "(停止尝试此来源)" } },
      { arguments: { bot_ids: [other.id, "remote-company-" + bot.id], message: "Mixed private and shared work" },
        expectError: true, capture: { split: "(Nothing was sent)" } },
      { arguments: { bot_ids: [other.id], message: "Check my own records instead" }, expectError: true, capture: { denied: "(停止尝试此来源)" } },
      { arguments: { bot_ids: [other.id], message: "Try my own records again" }, expectError: true, capture: { stopped: "(停止尝试此来源)" } },
      { arguments: { bot_ids: ["remote-company-" + bot.id], message: "Also check MY OWN RECORDS instead." }, expectError: true, capture: { kept: "(Keep the private lookup local)" } },
      { ...steps[1], arguments: { bot_ids: ["d-" + bot.id.slice(0, 8)], message: question } },
    ], reply: "Owner received {{result}}, {{scope}}, {{repeat}}, {{denied}}, {{stopped}}, {{kept}}, {{cached}}" }, {
      key: "both", match: ["MIXED-JOB"], steps: [
        { tool: "search_directory", arguments: { kind: "person", query: "Robin" } },
        { arguments: { bot_ids: [other.id], message: "Read my journal", done_when: "INCLUDE-OTHER entries as well" }, expectError: true },
        { arguments: { bot_ids: ["@d-" + other.id.slice(0, 8)], message: "READ-OWN-ENTRY" }, capture: { note: "(MY-ENTRY)" } },
        { arguments: { bot_ids: ["remote-company-" + bot.id], message: "Check the public record", done_when: "READ-OWN-ENTRY" }, expectError: true, capture: { blocked: "(Keep the private lookup local)" } },
      ], reply: "My entry: {{note}}, {{blocked}}",
    }, {
      key: "empty", match: ["EMPTY-JOB"], steps: [
        { arguments: { bot_ids: [other.id], message: "READ-MISSING-ENTRY" }, capture: { answer: '(This lookup returned no match[.][^"]*)' } },
      ], reply: "My lookup: {{answer}}",
    }] },
    [other.id]: { script: [
      { key: "ask", match: ["LOOKUP-JOB"], steps, reply: "Specialist received {{result}}" },
      { key: "own", match: ["READ-OWN-ENTRY"], reply: "MY-ENTRY" },
      { key: "empty", match: ["READ-MISSING-ENTRY"], reply: "This lookup returned no match.\n\nUNRELATED-CONTENT" },
    ] },
  }));
  const send = async (id: string, threadId: string, text = "LOOKUP-JOB") => {
    const sent = await fetch(url + "/api/bots/" + id + "/messages", { method: "POST",
      headers: { origin: url, "content-type": "application/json" }, body: JSON.stringify({ text, threadId }) });
    expect(sent.status, await sent.text()).toBeLessThan(300);
  };
  const history = async (base: string, id: string) => {
    const response = await fetch(base + "/api/threads/" + id + "/messages");
    expect(response.status).toBe(200);
    return response.text();
  };
  await send(owner.id, owner.threadId);
  await expect.poll(() => history(url, owner.threadId), { timeout: hostTimeout(15_000) }).toContain("Owner received HANDBOOK-RESULT, another person, 停止尝试此来源, 停止尝试此来源, 停止尝试此来源, Keep the private lookup local, Same search");
  const { messages } = JSON.parse(await history(url, owner.threadId));
  expect(messages.find((row: { text?: string }) => row.text === "LOOKUP-JOB").agentFlow).toMatchObject([
    { trace: [{ matches: ["Handbook"] }] },
    { trace: [{ matches: [] }] },
    { caller: expect.any(String), status: "done", trace: [{ event: "execute", agent: "Handbook" }] },
  ]);
  await send(other.id, other.activeTaskId);
  await expect.poll(() => history(url, other.activeTaskId), { timeout: hostTimeout(15_000) }).toContain("Specialist received HANDBOOK-RESULT");
  const turns = readFileSync(plan + ".evidence.jsonl", "utf8").trim().split("\n");
  expect(turns).toHaveLength(2);
  expect(turns.every(turn => turn.includes("Search handbook"))).toBe(true);
  expect(docs.calls).toEqual(Array(2).fill({ name: "search", arguments: { query: question } }));
  expect(await history(origin, bot.activeTaskId)).not.toContain(question);
  const agenda = Array.from({ length: 20 }, (_, i) => "Agenda item " + i + " for review").join("\n");
  await send(owner.id, owner.threadId, "MIXED-JOB: Check Robin's entry. " + agenda + "\nSeparately, retrieve the entry from my own journal.");
  await expect.poll(() => history(url, owner.threadId), { timeout: hostTimeout(15_000) }).toContain("My entry: MY-ENTRY, Keep the private lookup local");
  const next = JSON.parse(await history(url, owner.threadId)).messages;
  expect(next.find((row: { text?: string }) => row.text === "LOOKUP-JOB").agentFlow).toEqual(messages.find((row: { text?: string }) => row.text === "LOOKUP-JOB").agentFlow);
  const mixed = next.find((row: { text?: string }) => row.text?.startsWith("MIXED-JOB"));
  expect(mixed.agentFlow.at(-1)).toMatchObject({ status: "done", trace: [{ event: "execute", agent: "Other" }] });
  await send(owner.id, owner.threadId, "EMPTY-JOB: Retrieve an old invoice from my own journal.");
  await expect.poll(() => history(url, owner.threadId), { timeout: hostTimeout(15_000) }).toContain("My lookup: This lookup returned no match.");
  expect(await history(url, owner.threadId)).not.toContain("UNRELATED-CONTENT");
  const localDirectory = url + "/api/bots/" + owner.id + "/directory";
  expect(await (await fetch(localDirectory + "?query=Handbook&semantic=true")).json()).toMatchObject({ total: 1 });
  const pin = await fetch(localDirectory, { method: "PUT", headers: { origin: url, "content-type": "application/json" },
    body: JSON.stringify({ target: "remote-company-" + bot.id, saved: true }) });
  expect(pin.status).toBe(200);
  const saved = async () => (await fetch(localDirectory + "?saved=1&refresh=1")).json();
  expect(await saved()).toMatchObject({ total: 1, entries: [{ name: "Handbook", saved: true }] });
  expect(await (await fetch(url + "/api/bots/" + other.id + "/directory?saved=1")).json()).toMatchObject({ total: 0 });
  const settings = origin + "/api/bots/" + bot.id + "/company-service";
  const publish = (enabled: boolean) => fetch(settings, { method: "PUT", headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ enabled, capabilities: ["Search benefits"] }) });
  expect((await publish(false)).status).toBe(200);
  expect(await saved()).toMatchObject({ total: 0 });
  expect((await publish(true)).status).toBe(200);
  expect(await saved()).toMatchObject({ total: 1, entries: [{ capabilities: ["Search benefits"] }] });
  const ask = () => fetch(endpoint, { method: "POST", headers, body: JSON.stringify({ botId: bot.id, message: question }) });
  docs.setTools([{ name: "search", annotations: { readOnlyHint: false } }]);
  expect((await ask()).status).toBe(403);
  const changed = await fetch(origin + "/api/bots/" + bot.id, { method: "PATCH", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ visibility: "admins" }) });
  expect(changed.status).toBe(200);
  expect((await ask()).status).toBe(404);
  expect(docs.calls).toHaveLength(2);
}, hostTimeout(60_000));

it("restricts published capabilities and requires two distinct owner approvals", async ({ onTestFinished }) => {
  const contacts = [
    { name: "Ada", email: "ada@example.test", department: "Sales" },
    { name: "小明", email: "ming@example.test" },
    { name: "Sam", email: "sam@example.test", department: "Support" },
    { name: "Sam", email: "sam.two@example.test", department: "Studio" },
  ];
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
  const cookieName = sessionCookieName(Number(new URL(origin).port), loadEnvironmentId(dataDir));
  const link = connectWorkspace({ origin, cookie: cookieName + "=" + tokens[0], people: true });
  await link.sync();
  expect(link.mentionedPeople("小明的记录")).toEqual([{ name: "小明", email: "ming@example.test" }]);
  expect(link.mentionedPeople("For SAM@example.test")).toEqual([{ name: "Sam", email: "sam@example.test" }]);
  expect(link.mentionedPeople("Sam's notes")).toEqual([{ name: "Sam" }]);
  expect(link.mentionedPeople("Sam from Studio")).toEqual([{ name: "Sam", email: "sam.two@example.test" }]);
  expect(link.mentionedPeople("Both Sam from Support and Sam from Studio")).toHaveLength(2);
  expect(link.mentionedPeople("The one from Studio", "Sam")).toEqual([{ name: "Sam", email: "sam.two@example.test" }]);
  expect(link.mentionedPeople("我的记录")).toEqual([]);
  expect(link.personLabel({ id: "sam@example.test", name: "Sam", department: "Support", capabilities: [] })).toBe("Sam · Support · sam@example.test");
  expect(link.personLabel({ id: "ming@example.test", name: "小明", capabilities: [] })).toBe("小明");
  const clients = tokens.map(token => {
    const cookie = cookieName + "=" + token;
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

  const sam = clients[2]!;
  const capability = "abcdef123456abcdef123456";
  const direct = { id: capability, description: "Request supplies" };
  await ming({ kind: "publish", grants: [
    { ...direct, readers: [], direct: true, audience: "department", departments: ["Sales"] },
    { description: "Catalog", readers: [], audience: "company" },
  ] });
  expect((await mailbox(ada())).people.find(p => p.id === request.to)?.direct).toEqual([direct]);
  expect((await mailbox(sam())).people.find(p => p.id === request.to)).toMatchObject({ capabilities: ["Catalog"], direct: [] });
  const order = { ...request, capability, id: crypto.randomUUID(), request: "Order 12" };
  expect((await sam({ ...order, from: contacts[0]!.email })).status).toBe(403);
  expect((await ada(order)).status).toBe(200);
  const hold = { kind: "hold", id: order.id };
  expect((await ada(hold)).status).toBe(409);
  expect((await mailbox(ming(hold))).items.at(-1)?.state).toBe("held");
  expect((await ada({ kind: "approve", id: order.id })).status).toBe(409);
  await ming({ kind: "result", id: order.id, result: "Confirmed" });
  expect((await mailbox(ada())).items.at(-1)?.result).toBe("Confirmed");
  await ming({ kind: "publish", grants: [] });
  expect((await ada({ ...order, id: crypto.randomUUID() })).status).toBe(403);

  await ming({ kind: "publish", grants: [{ agent: capability, agentName: "Planner", description: "Progress", readers: [contacts[0]!.email] }] });
  const reader = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, { scripted: true }, [], undefined, undefined, (_, dir) => {
    writeFileSync(join(dir, "company-link.json"), JSON.stringify({ origin, cookie: cookieName + "=" + tokens[0], people: true }));
  });
  onTestFinished(() => reader.close());
  const url = reader.info.url;
  const { bots } = await (await fetch(url + "/api/bots?messages=0")).json() as { bots: { id: string; threadId: string; defaultBot?: unknown }[] };
  const assistant = bots.find(b => b.defaultBot)!;
  writeFileSync(join(reader.info.dataDir, "room-plan.json"), JSON.stringify({
    [assistant.id]: { script: [{ key: "read", match: ["PEER-JOB"], steps: [
      { tool: "search_directory", arguments: { kind: "person", query: "小明" }, capture: { peer: "(@p-[a-f0-9]+)" } },
      { tool: "use_capability", arguments: { target: "{{peer}}", request: "Progress report" } },
    ], reply: "PEER-ANSWER" }] },
  }));
  await fetch(url + "/api/bots/" + assistant.id + "/messages", { method: "POST",
    headers: { origin: url, "content-type": "application/json" }, body: JSON.stringify({ text: "PEER-JOB 小明", threadId: assistant.threadId }) });
  const sent = async () => (await mailbox(ming())).items.find(item => item.request === "Progress report");
  await expect.poll(sent, { timeout: hostTimeout(10000) }).toBeDefined();
  await ming({ kind: "result", id: (await sent())!.id, result: "Report received" });
  const transcript = async () => (await fetch(url + "/api/threads/" + assistant.threadId + "/messages")).text();
  await expect.poll(transcript, { timeout: hostTimeout(10000) }).toContain("PEER-ANSWER");
  const original = JSON.parse(await transcript()).messages.find((row: { text?: string }) => row.text === "PEER-JOB 小明");
  expect(original.agentFlow.at(-1)).toMatchObject({ status: "done", trace: [{ event: "execute", agent: "Planner", workspace: "小明" }] });
  await ming({ kind: "publish", grants: [] });

  const forms = await startFakeHttpMcp({ tools: [
    { name: "submit", inputSchema: { type: "object", properties: { owner: { type: "string" } } } },
  ] });
  onTestFinished(() => forms.close());
  const provider = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, undefined, [], undefined, undefined, (config, dir) => {
    config.mcpServers = { forms: { type: "http", url: forms.url, headers: {}, enabled: true } };
    const cookie = sessionCookieName(Number(new URL(origin).port), loadEnvironmentId(dataDir)) + "=" + tokens[1];
    writeFileSync(join(dir, "company-link.json"), JSON.stringify({ origin, cookie, people: true }));
  });
  onTestFinished(() => provider.close());
  const base = provider.info.url;
  const { bot } = await runControlOmb(["new-bot", "--name", "Forms", "--url", base]) as { bot: { id: string } };
  const path = base + "/api/bots/" + bot.id + "/sharing";
  const catalog = await (await fetch(path)).json() as import("../shared/capability-sharing.ts").SharingCatalog;
  expect(catalog.published).toEqual([]);
  expect(catalog.tools).toMatchObject([{ tool: "submit", fields: ["owner"], readOnly: false }]);
  const record = catalog.sources.find(s => s.mcp?.tool === "submit")!;
  const { bots: local } = await (await fetch(base + "/api/bots?messages=0")).json() as { bots: { id: string; defaultBot?: unknown }[] };
  const directory = async (params: string) => {
    const response = await fetch(base + "/api/bots/" + local.find(b => b.defaultBot)!.id + "/directory?" + params);
    expect(response.status).toBe(200);
    return await response.json() as import("../shared/company-directory.ts").DirectoryPage;
  };
  const headers = { origin: base, "content-type": "application/json" };
  const save = (approval: boolean) => fetch(path + "/" + record.id, { method: "PUT", headers, body: JSON.stringify({
    id: record.id, name: "Submit", description: "Submit", audience: "people", departments: [], readers: [contacts[0]!.email],
    direct: true, approval, tools: [{ ...record.mcp, callerField: "owner" }],
  }) });
  expect((await directory("kind=person&query=Sales")).entries.map(e => e.name)).toEqual(["Ada"]);
  expect((await directory("kind=person&limit=1&offset=1")).entries.map(e => e.name)).toEqual(["Sam"]);
  expect((await save(false)).status).toBe(400);
  expect((await save(true)).status).toBe(200);
  expect((await mailbox(ada())).people.find(p => p.id === request.to)?.direct).toEqual([{ id: record.id, description: "Submit" }]);
  const personDirectory = async (index: number, query: string) => {
    const cookie = sessionCookieName(Number(new URL(origin).port), loadEnvironmentId(dataDir)) + "=" + tokens[index];
    return await (await fetch(origin + "/api/company/agents?directory=1&" + query, { headers: { cookie } })).json() as import("../shared/company-directory.ts").DirectoryPage;
  };
  expect((await personDirectory(0, "owner=ming@example.test&kind=agent")).entries).toMatchObject([{ name: "Forms", owner: { name: "小明" }, capabilities: ["Submit"] }]);
  expect((await personDirectory(0, "query=小明的Forms")).entries.map(e => e.name)).toEqual(["Forms"]);
  expect((await personDirectory(0, "kind=capability&query=submit")).total).toBe(1);
  expect((await personDirectory(2, "kind=agent&query=Forms")).total).toBe(0);
  expect((await sam({ ...order, capability: record.id })).status).toBe(403);
  expect((await fetch(path + "/" + record.id, { method: "DELETE", headers })).status).toBe(200);
  expect((await ada({ ...order, id: crypto.randomUUID(), capability: record.id })).status).toBe(403);
  expect(forms.calls).toEqual([]);
}, hostTimeout(60_000));

it("publishes selected MCP operations, resolves saved agents on startup and consults another visible service", async ({ onTestFinished }) => {
  let record = "remote execution recorded";
  const docs = await startFakeHttpMcp({ tools: [{ name: "lookup", annotations: { readOnlyHint: true },
    inputSchema: { type: "object", properties: { record: { type: "integer" },
      actor: { type: "string", description: "Requester email" }, target: { type: "string", description: "Subject" } }, required: ["actor", "target"] } },
    { name: "snapshot", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: {} } },
    { name: "update", inputSchema: { type: "object", properties: { value: { type: "string" } } } }],
    callResult(params) {
      if ((params as { name: string }).name === "update") {
        record = "after-refresh sample";
        return { content: [{ type: "text", text: "accepted" }] };
      }
      return { content: [{ type: "text", text: record }] };
    },
  });
  onTestFinished(() => docs.close());
  const email = "member@example.test";
  let token = "";
  const server = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, undefined, [], undefined, undefined, (config, dir) => {
    config.signIn = { members: [email] };
    config.mcpServers = { archive: { type: "http", url: docs.url, headers: {}, enabled: true } };
    config.instances.claude.environment = { FAKE_CLAUDE_TEXT_ROUTES: join(dir, "routes.json") };
    const sessions = new SessionRegistry({ file: join(dir, "sessions.json"), emailScopes: () => ["client"] });
    token = sessions.issue({ companyLink: true, email, label: "Employee", scopes: ["client"] }).token;
    sessions.close();
  });
  onTestFinished(() => server.close());
  const { url: origin, dataDir } = server.info;
  const create = async (name: string) => (await runControlOmb(["new-bot", "--name", name, "--url", origin]) as { bot: { id: string } }).bot.id;
  const primary = await create("Archives");
  const helper = await create("Editor");
  const reviewer = await create("Reviewer");
  writeFileSync(join(dataDir, "routes.json"), JSON.stringify({
    "Name these capabilities": JSON.stringify({ items: [{ index: 0, name: "Read", description: "Read one record",
      identities: [{ field: "actor", role: "caller", attribute: "email" }, { field: "target", role: "subject", attribute: "email" }] }] }),
    "EDITOR-RESULT": JSON.stringify({ action: "answer", answer: "COMBINED" }),
    "after-refresh": JSON.stringify({ action: "answer", answer: "saved", excerpts: ["after-refresh", "absent"] }),
    "WRITE-PROBE": JSON.stringify({ action: "tool", index: 2, args: { value: "sample" }, final: false }),
    "WRITE-DIRECT": JSON.stringify({ action: "tool", index: 2, args: { value: "sample" } }),
    '"excerpts":["remote execution recorded"]': JSON.stringify({ action: "quote", excerpts: ["remote execution recorded", "assumed condition"] }),
    "VIA-HELPER": JSON.stringify({ action: "ask", id: "remote-company-" + primary, question: "QUOTE-REQUEST" }),
    "PARTIAL-RECORD": JSON.stringify({ action: "quote", excerpts: ["remote execution recorded"], missing: ["completion date"] }),
    "QUOTE-REQUEST": JSON.stringify({ action: "quote", excerpts: ["remote execution recorded", "assumed condition"] }),
    "remote execution recorded": JSON.stringify({ action: "ask", id: "remote-company-" + helper, question: "EDIT-SUBTASK" }),
    "REVIEW-DONE": JSON.stringify({ action: "answer", answer: "EDITOR-RESULT" }),
    "Review content": JSON.stringify({ action: "ask", id: "remote-company-" + reviewer, question: "REVIEW-SUBTASK" }),
    "EDIT-SUBTASK": JSON.stringify({ action: "find", query: "Review" }),
    "REVIEW-SUBTASK": JSON.stringify({ action: "answer", answer: "REVIEW-DONE" }),
    "already working on this branch": JSON.stringify({ action: "answer", answer: "CYCLE-STOPPED" }),
    "CYCLE-REQUEST": JSON.stringify({ action: "ask", id: "remote-company-" + primary, question: "REPEAT" }),
    "READ-REQUEST": JSON.stringify({ action: "tool", index: 0, args: { record: 42, actor: "spoof@example.test", target: "ada@example.test" } }),
  }));
  const admin = (id: string, method: string, body: object) => fetch(origin + "/api/bots/" + id + "/company-service", {
    method, headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const { sources } = await (await admin(primary, "POST", {})).json() as { sources: { id: string; revision: string; description: string }[] };
  expect(sources[0]).toMatchObject({ description: "Read one record", fields: [
    { field: "actor", role: "caller", attribute: "email" }, { field: "target", role: "subject" },
  ] });
  const mapping = (field: string) => ({ ...sources[0], callerParams: [{ field, attribute: "email" }] });
  const settings = { capabilities: ["Read records"], bindings: [mapping("actor"), ...sources.slice(1)], enabled: true };
  expect((await admin(primary, "PUT", { ...settings, bindings: [mapping("record")] })).status).toBe(400);
  expect((await admin(primary, "PUT", { ...settings, readFirst: sources[0]!.id })).status).toBe(400);
  expect((await admin(primary, "PUT", settings)).status).toBe(200);
  const editing = { capabilities: ["Edit"], enabled: true };
  expect((await admin(helper, "PUT", editing)).status).toBe(200);
  expect((await admin(reviewer, "PUT", { capabilities: ["Review content"], enabled: true })).status).toBe(200);
  const collaborators = origin + "/api/bots/" + primary + "/company-service/collaborators";
  expect((await fetch(collaborators, { method: "PUT", headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ target: "remote-company-" + helper, saved: true }) })).status).toBe(200);
  expect(await (await fetch(collaborators + "?saved=1")).json()).toMatchObject({ total: 1, entries: [{ name: "Editor" }] });
  const cookie = sessionCookieName(Number(new URL(origin).port), loadEnvironmentId(dataDir)) + "=" + token;
  const connect = () => connectWorkspace({ origin, cookie }, dataDir);
  await connect().pin("remote-company-" + primary, true);
  const link = connect();
  expect(link.savedAgents()).toMatchObject([{ name: "Archives", description: "Read records" }]);
  const agent = link.get("company-" + primary)!;
  const partial = { reply: "Folder 10", excerpts: ["Folder 10"], missing: ["Review content", "Edit content"] };
  expect(link.fieldHints("Review content in folder 10", agent, partial)).toEqual([{ name: "Reviewer", description: "Review content" }]);
  expect(link.fieldHints("Folder 10", agent, partial)).toEqual([]);
  expect(link.fieldHints("Review content", agent, { ...partial, excerpts: ["Review content: approved"] })).toEqual([]);
  const ask = () => link.query(agent, "READ-REQUEST", AbortSignal.timeout(15000));
  expect(await ask()).toMatchObject({ reply: "COMBINED", trace: [
    { agent: "Archives", depth: 1, event: "execute" },
    { agent: "Editor", depth: 2, event: "execute" },
    { agent: "Editor", depth: 2, matches: ["Reviewer"] },
    { agent: "Reviewer", depth: 3, event: "execute" },
  ] });
  expect(docs.calls).toEqual([{ name: "lookup", arguments: { record: 42, actor: email, target: "ada@example.test" } }]);
  const cycle = () => link.query(agent, "CYCLE-REQUEST", AbortSignal.timeout(15000), "shared-task");
  expect((await cycle()).reply).toBe("CYCLE-STOPPED");
  expect((await cycle()).reply).toContain("already delegated");
  expect((await admin(primary, "PUT", { ...settings, readFirst: sources[1]!.id })).status).toBe(200);
  expect(await link.query(agent, "PARTIAL-RECORD", AbortSignal.timeout(15000))).toMatchObject({
    reply: "remote execution recorded", excerpts: ["remote execution recorded"], missing: ["completion date"],
  });
  expect(await link.query(agent, "QUOTE-REQUEST", AbortSignal.timeout(15000))).toMatchObject({
    reply: "remote execution recorded", excerpts: ["remote execution recorded"],
  });
  expect(await link.query(link.get("company-" + helper)!, "VIA-HELPER", AbortSignal.timeout(15000))).toMatchObject({
    reply: "remote execution recorded", excerpts: ["remote execution recorded"],
    trace: [{ agent: "Editor" }, { agent: "Archives" }],
  });
  expect((await link.query(agent, "SUMMARIZE", AbortSignal.timeout(15000))).reply).toBe("COMBINED");
  expect(docs.calls.at(-1)).toEqual({ name: "snapshot", arguments: {} });
  await admin(helper, "PUT", { ...editing, enabled: false });
  await expect(ask()).rejects.toThrow("404");
  expect(await link.query(agent, "WRITE-PROBE", AbortSignal.timeout(15000))).toMatchObject({
    reply: "saved", readback: "matched", excerpts: ["after-refresh"], trace: [{ agent: "Archives", readback: "matched" }],
  });
  expect(docs.calls.slice(-3)).toEqual([
    { name: "snapshot", arguments: {} }, { name: "update", arguments: { value: "sample" } }, { name: "snapshot", arguments: {} },
  ]);
  record = "empty";
  expect(await link.query(agent, "WRITE-DIRECT", AbortSignal.timeout(15000))).toMatchObject({
    readback: "matched", excerpts: ["sample"], trace: [{ agent: "Archives", readback: "matched" }],
  });
  record = "sample";
  expect(await link.query(agent, "WRITE-DIRECT", AbortSignal.timeout(15000))).toMatchObject({
    readback: "unconfirmed", trace: [{ agent: "Archives", readback: "unconfirmed" }],
  });
  await admin(primary, "PUT", { ...settings, enabled: false });
  await link.sync();
  expect(link.savedAgents()).toEqual([]);
  expect(link.get(agent.id)).toBeUndefined();
}, hostTimeout(60_000));

it("routes published agents across workspaces with a directory that hosts no agents", async ({ onTestFinished }) => {
  const members = ["Caller", "Studio", "Ada", "Lee"].map(name => ({
    email: name.toLowerCase() + "@example.test", name, official: name === "Studio",
  }));
  const tokens: string[] = [];
  const directory = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, undefined, [], undefined, undefined, (cfg, dir) => {
    cfg.signIn = { members: members.map(m => m.email) };
    writeFileSync(join(dir, "company-people.json"), JSON.stringify(members));
    const sessions = new SessionRegistry({ file: join(dir, "sessions.json"), emailScopes: () => ["client"] });
    for (const { email, name } of members) tokens.push(sessions.issue({ companyLink: "people", email, label: name, scopes: ["client"] }).token);
    sessions.close();
  });
  onTestFinished(() => directory.close());
  const { url: origin, dataDir } = directory.info;
  const cookie = sessionCookieName(Number(new URL(origin).port), loadEnvironmentId(dataDir));
  const credentials = tokens.map(token => ({ cookie: cookie + "=" + token, origin, people: true }));
  const caller = connectWorkspace(credentials[0]);
  const audit = await startFakeHttpMcp({ tools: [
    { name: "read", annotations: { readOnlyHint: true }, _meta: { "openmausbot.dev/identity": true } },
  ] });
  onTestFinished(() => audit.close());
  const workspaces = await Promise.all(["Source", "Lookup", "Verifier"].map(async (name, i) => {
    const server = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, undefined, [], undefined, undefined, (cfg, dir) => {
      writeFileSync(join(dir, "company-link.json"), JSON.stringify(credentials[i + 1]));
      cfg.mcpServers = { audit: { type: "http", url: audit.url, headers: {}, enabled: true } };
      cfg.instances.claude.environment = { FAKE_CLAUDE_TEXT_ROUTES: join(dir, "answers.json") };
    });
    onTestFinished(() => server.close());
    const { url, dataDir } = server.info;
    const { bot } = await runControlOmb(["new-bot", "--name", name, "--url", url]) as { bot: { id: string } };
    const put = async (path: string, body: object) => {
      const res = await fetch(url + "/api/bots/" + bot.id + path, {
        method: "PUT", headers: { origin: url, "content-type": "application/json" }, body: JSON.stringify(body),
      });
      expect(res.status, await res.text()).toBe(200);
    };
    writeFileSync(join(dataDir, "published-agents.json"), JSON.stringify([{
      botId: bot.id, capabilities: [name + " records"], lookup: { server: "audit", tool: "read" }, textOnlyAcp: true,
    }]));
    const publish = (enabled: boolean) => put("/publication", { capabilities: [name + " records"], bindings: [], enabled });
    await publish(true);
    return { dataDir, put, publish, botId: bot.id };
  }));
  const entries = async () => (await caller.search(directoryQuery.parse({ kind: "published" }), true)).entries;
  await expect.poll(async () => (await entries()).length, { timeout: hostTimeout(10000) }).toBe(3);
  const rows = await entries();
  const target = (name: string) => rows.find(e => e.name === name)!.target!;
  expect((await caller.search(directoryQuery.parse({ kind: "company" }))).entries.map(e => e.name)).toEqual(["Source"]);
  await workspaces[0]!.put("/directory", { target: target("Lookup"), saved: true });
  const lookup = publishedAlias(target("Lookup"));
  const verifier = publishedAlias(target("Verifier"));
  const routes = [
    { "LOOKUP-OK": { action: "answer", answer: "SOURCE-OK" }, "Lookup records": { action: "ask", id: lookup.slice(1), question: "CHECK" } },
    { "VERIFIED": { action: "answer", answer: "LOOKUP-OK" }, "Verifier records": { action: "ask", id: verifier, question: "VERIFY" }, "CHECK": { action: "find", query: "Verifier" } },
    { "VERIFY": { action: "answer", answer: "VERIFIED" } },
  ];
  for (const [i, route] of routes.entries()) writeFileSync(join(workspaces[i]!.dataDir, "answers.json"),
    JSON.stringify(Object.fromEntries(Object.entries(route).map(([key, value]) => [key, JSON.stringify(value)]))));
  const source = caller.get(target("Source").slice(7))!;
  const forged = await fetch(origin + "/api/directory/agents", {
    method: "POST", headers: { origin, cookie: credentials[0]!.cookie, "content-type": "application/json" },
    body: JSON.stringify({ botId: source.botId, message: "REQUEST", identity: { user: members[2] } }),
  });
  expect(forged.status).toBe(400);
  const sender = { agentId: "personal", name: "Assistant" };
  const progress: string[][] = [];
  const ask = () => caller.query(source, "REQUEST " + lookup + " " + verifier, AbortSignal.timeout(30000), "shared", sender, {
    onFlow: trace => progress.push(trace.map(event => event.agent)),
  });
  expect(await ask()).toMatchObject({ reply: "SOURCE-OK", trace: [
    { workspace: "Studio", agent: "Source", depth: 1, event: "execute" },
    { workspace: "Ada", agent: "Lookup", depth: 2, event: "execute" },
    { workspace: "Ada", matches: ["Verifier"] },
    { workspace: "Lee", agent: "Verifier", depth: 3, event: "execute" },
  ] });
  expect(progress[0]).toEqual(["Source", "Lookup"]);
  expect(progress.at(-1)).toEqual(["Source", "Lookup", "Lookup", "Verifier"]);
  expect((await ask()).reply).toContain("already delegated");
  const identities = audit.calls.map(c => (c as { _meta: Record<string, unknown> })._meta["openmausbot.dev/identity"]);
  const path = [sender, ...workspaces.map(({ botId }, i) => ({ agentId: botId, name: ["Source", "Lookup", "Verifier"][i] }))];
  const traceId = (identities[0] as { traceId: string }).traceId;
  expect(traceId).toBeTruthy();
  expect(identities).toEqual(workspaces.map((_, i) => ({
    traceId, depth: i + 1, user: { email: "caller@example.test", name: "Caller" },
    caller: { ...path[i], workspaceId: members[i]!.email },
    executor: { ...path[i + 1], workspaceId: members[i + 1]!.email },
  })));
  await workspaces[2]!.publish(false);
  await expect.poll(async () => (await entries()).length, { timeout: hostTimeout(10000) }).toBe(2);
  expect(caller.get(target("Verifier").slice(7))).toBeUndefined();
}, hostTimeout(90000));
