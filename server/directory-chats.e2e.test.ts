import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import type { DirectoryTurn, SavedAgent } from "../shared/company-directory.ts";
import { loadEnvironmentId } from "./environment.ts";
import { sessionCookieName } from "./request-auth.ts";
import { SessionRegistry } from "./sessions.ts";
import { openSse } from "./testing/sse.ts";
import { fingerprint } from "./capability-sharing.ts";
import { hostTimeout } from "./testing/host-timeout.ts";

it("chats with a saved agent directly and keeps follow-ups in the selected thread", async ({ onTestFinished }) => {
  const email = "reader@example.test";
  const publisher = "publisher@example.test";
  let token = "", publisherToken = "";
  const remote = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, undefined, [], undefined, undefined, (config, dir) => {
    config.signIn = { members: [email, publisher] };
    const sessions = new SessionRegistry({ file: join(dir, "sessions.json"), emailScopes: () => ["client"] });
    token = sessions.issue({ companyLink: true, email, label: "Reader", scopes: ["client"] }).token;
    publisherToken = sessions.issue({ companyLink: true, email: publisher, label: "Publisher", scopes: ["client"] }).token;
    sessions.close();
  });
  onTestFinished(() => remote.close());
  const { url: origin, dataDir } = remote.info;
  const cookieName = sessionCookieName(Number(new URL(origin).port), loadEnvironmentId(dataDir));
  const provider = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, undefined, [], undefined, undefined, (config, dir) => {
    writeFileSync(join(dir, "company-link.json"), JSON.stringify({ origin, cookie: cookieName + "=" + publisherToken }));
    const file = join(dir, "answers.json");
    writeFileSync(file, JSON.stringify({
      "BLUE-ANSWER": ["REMEM", "BERED"],
      "FIRST-QUESTION": ['{"action":"answer","answer":"BLUE', '-ANSWER"}'],
      "FOLLOW-UP": ["NEW", "-THREAD"],
    }));
    config.instances.claude.environment = { FAKE_CLAUDE_TEXT_ROUTES: file };
  });
  onTestFinished(() => provider.close());
  const { bot } = await runControlOmb(["new-bot", "--name", "Guide", "--url", provider.info.url]) as { bot: { id: string } };
  const { bot: second } = await runControlOmb(["new-bot", "--name", "Editor", "--url", provider.info.url]) as { bot: { id: string } };
  const editor = "remote-workspace-" + fingerprint([publisher, second.id]);
  for (const item of [bot, second]) {
    const url = provider.info.url;
    const response = await fetch(url + "/api/bots/" + item.id + "/publication", {
      method: "PUT", headers: { origin: url, "content-type": "application/json" },
      body: JSON.stringify({ capabilities: ["Help"], bindings: [], enabled: true }),
    });
    expect(response.status).toBe(200);
  }
  const cookie = cookieName + "=" + token;
  await expect.poll(async () => {
    const response = await fetch(origin + "/api/directory/agents", { headers: { cookie } });
    return (await response.json() as { agents: unknown[] }).agents.length;
  }, { timeout: hostTimeout(10000) }).toBe(2);
  const local = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, undefined, [], undefined, undefined, (_, dir) => {
    writeFileSync(join(dir, "company-link.json"), JSON.stringify({ origin, cookie }));
  });
  onTestFinished(() => local.close());
  const { url } = local.info;
  const { bots } = await (await fetch(url + "/api/bots?messages=0")).json() as { bots: { id: string; defaultBot?: object; threadId: string }[] };
  const owner = bots.find(b => b.defaultBot)!;
  const events = await openSse(url + "/api/events");
  onTestFinished(() => events.close());
  const target = "remote-workspace-" + fingerprint([publisher, bot.id]);
  const headers = { origin: url, "content-type": "application/json" };
  const save = (saved: boolean, id = target) => fetch(url + "/api/bots/" + owner.id + "/directory", {
    method: "PUT", headers, body: JSON.stringify({ target: id, saved }),
  });
  const chats = url + "/api/directory/chats";
  const list = async () => (await fetch(chats)).json() as Promise<SavedAgent[]>;
  const post = (body: object) => fetch(chats, { method: "POST", headers, body: JSON.stringify({ target, ...body }) });
  const history = async (threadId: string) => (await fetch(chats + "?" + new URLSearchParams({ target, threadId }))).json() as Promise<DirectoryTurn[]>;
  async function ask(threadId: string, message: string, reply: string) {
    const response = await post({ action: "send", threadId, message });
    expect(response.status).toBe(202);
    const { id } = await response.json() as { id: number };
    const first = await events.until(frame => frame.kind === "directory.chat" && frame.update?.id === id, hostTimeout(15000));
    expect(first.update).toMatchObject({ target, threadId, offset: 0 });
    expect(reply.startsWith(first.update.delta)).toBe(true);
    expect(first.update.delta.length).toBeGreaterThan(0);
    expect(first.update.delta.length).toBeLessThan(reply.length);
    expect((await history(threadId)).at(-1)).toMatchObject({ reply: null, partial: first.update.delta });
    await events.until(frame => frame.kind === "directory.chat" && !frame.update && !frame.flow && frame.seq > first.seq, hostTimeout(15000));
    expect(events.frames.filter(frame => frame.update?.id === id).map(frame => frame.update.delta).join("")).toBe(reply);
    expect((await history(threadId)).at(-1)?.reply).toBe(reply);
  }
  const first = randomUUID();
  expect((await save(true)).status).toBe(200);
  expect(await list()).toMatchObject([{ id: target, name: "Guide", threads: [] }]);
  await ask(first, "FIRST-QUESTION", "BLUE-ANSWER");
  await ask(first, "FOLLOW-UP", "REMEMBERED");
  const other = randomUUID();
  await ask(other, "FOLLOW-UP", "NEW-THREAD");
  writeFileSync(join(provider.info.dataDir, "answers.json"), JSON.stringify({
    "CHECKED-OK": ["NEW", "-THREAD"],
    "REVIEW-NOW": "CHECKED-OK",
    "Editor": JSON.stringify({ action: "ask", id: editor, question: "REVIEW-NOW" }),
    "COLLABORATE": JSON.stringify({ action: "find", query: "Editor" }),
  }));
  await ask(other, "COLLABORATE", "NEW-THREAD");
  const flow = (await history(other)).at(-1)?.flow;
  expect(flow?.trace).toMatchObject([
    { event: "execute", agent: "Guide" },
    { matches: ["Editor"], agent: "Guide" },
    { event: "execute", agent: "Editor", depth: 2, finished: true },
  ]);
  expect(events.frames.some(frame => frame.flow?.threadId === other && frame.flow.entry.trace.length === 2)).toBe(true);
  expect(JSON.stringify(flow)).not.toContain(editor);
  const [agent] = await list();
  expect(agent.threads).toHaveLength(2);
  expect(agent.threads[1]).toMatchObject({ threadId: first, unread: true });
  await post({ action: "read", threadId: first, through: agent.threads[1].lastId });
  expect((await list())[0].threads[1].unread).toBe(false);
  expect(await (await fetch(url + "/api/threads/" + owner.threadId + "/messages")).text()).not.toContain("FIRST-QUESTION");
  await save(false);
  expect(await list()).toEqual([]);
  expect((await post({ action: "send", threadId: first, message: "FOLLOW-UP" })).status).toBe(404);
  await save(true);
  expect((await history(first)).map(turn => turn.reply)).toEqual(["BLUE-ANSWER", "REMEMBERED"]);
  await save(true, editor);
  await post({ action: "pin", target: editor, pinned: true });
  expect((await list())[0]).toMatchObject({ id: editor, pinned: true, threads: [] });
  expect(await (await fetch(chats + "?" + new URLSearchParams({ target: editor, threadId: first }))).json()).toEqual([]);
  await post({ action: "rename", threadId: first, title: "Travel" });
  await post({ action: "pinThread", threadId: first, pinned: true });
  await post({ action: "archive", threadId: first, archived: true });
  const guide = async () => (await list()).find(item => item.id === target)!;
  expect((await guide()).threads.find(t => t.threadId === first)).toMatchObject({
    title: "Travel", pinned: true, archivedAt: expect.any(Number), updatedAt: expect.any(Number),
  });
  await post({ action: "archive", threadId: first, archived: false });
  expect((await guide()).threads.find(t => t.threadId === first)?.archivedAt).toBeUndefined();
  await post({ action: "delete", threadId: first });
  expect(await history(first)).toEqual([]);
  expect((await guide()).threads.map(t => t.threadId)).toEqual([other]);
  expect((await history(other))[0].reply).toBe("NEW-THREAD");
  await post({ action: "delete", threadId: other });
  expect((await guide()).threads).toEqual([]);
}, hostTimeout(60000));
