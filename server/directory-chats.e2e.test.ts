import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import type { DirectoryTurn, SavedAgent } from "../shared/company-directory.ts";
import { loadEnvironmentId } from "./environment.ts";
import { sessionCookieName } from "./request-auth.ts";
import { SessionRegistry } from "./sessions.ts";
import { hostTimeout } from "./testing/host-timeout.ts";

it("chats with a saved agent directly and keeps follow-ups in the selected thread", async ({ onTestFinished }) => {
  const email = "reader@example.test";
  let token = "";
  const remote = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, undefined, [], undefined, undefined, (config, dir) => {
    config.signIn = { members: [email] };
    const sessions = new SessionRegistry({ file: join(dir, "sessions.json"), emailScopes: () => ["client"] });
    token = sessions.issue({ companyLink: true, email, label: "Reader", scopes: ["client"] }).token;
    sessions.close();
    const file = join(dir, "answers.json");
    writeFileSync(file, JSON.stringify({ "BLUE-ANSWER": "REMEMBERED", "FIRST-QUESTION": "BLUE-ANSWER", "FOLLOW-UP": "NEW-THREAD" }));
    config.instances.claude.environment = { FAKE_CLAUDE_TEXT_ROUTES: file };
  });
  onTestFinished(() => remote.close());
  const { url: origin, dataDir } = remote.info;
  const { bot } = await runControlOmb(["new-bot", "--name", "Guide", "--url", origin]) as { bot: { id: string } };
  const { bot: second } = await runControlOmb(["new-bot", "--name", "Editor", "--url", origin]) as { bot: { id: string } };
  writeFileSync(join(dataDir, "published-agents.json"), JSON.stringify([bot, second].map(item => ({ botId: item.id, capabilities: ["Help"] }))));
  const cookie = sessionCookieName(Number(new URL(origin).port), loadEnvironmentId(dataDir)) + "=" + token;
  const local = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, undefined, [], undefined, undefined, (_, dir) => {
    writeFileSync(join(dir, "company-link.json"), JSON.stringify({ origin, cookie }));
  });
  onTestFinished(() => local.close());
  const { url } = local.info;
  const { bots } = await (await fetch(url + "/api/bots?messages=0")).json() as { bots: { id: string; defaultBot?: object; threadId: string }[] };
  const owner = bots.find(b => b.defaultBot)!;
  const target = "remote-workspace-" + bot.id;
  const headers = { origin: url, "content-type": "application/json" };
  const save = (saved: boolean, id = target) => fetch(url + "/api/bots/" + owner.id + "/directory", {
    method: "PUT", headers, body: JSON.stringify({ target: id, saved }),
  });
  const chats = url + "/api/directory/chats";
  const list = async () => (await fetch(chats)).json() as Promise<SavedAgent[]>;
  const post = (body: object) => fetch(chats, { method: "POST", headers, body: JSON.stringify({ target, ...body }) });
  const history = async (threadId: string) => (await fetch(chats + "?" + new URLSearchParams({ target, threadId }))).json() as Promise<DirectoryTurn[]>;
  async function ask(threadId: string, message: string, reply: string) {
    expect((await post({ action: "send", threadId, message })).status).toBe(202);
    await expect.poll(async () => (await history(threadId)).at(-1)?.reply, { timeout: hostTimeout(15000) }).toBe(reply);
  }
  const first = randomUUID();
  expect((await save(true)).status).toBe(200);
  expect(await list()).toMatchObject([{ id: target, name: "Guide", threads: [] }]);
  await ask(first, "FIRST-QUESTION", "BLUE-ANSWER");
  await ask(first, "FOLLOW-UP", "REMEMBERED");
  await ask(randomUUID(), "FOLLOW-UP", "NEW-THREAD");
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
  const editor = "remote-workspace-" + second.id;
  await save(true, editor);
  await post({ action: "pin", target: editor, pinned: true });
  expect((await list())[0]).toMatchObject({ id: editor, pinned: true, threads: [] });
  expect(await (await fetch(chats + "?" + new URLSearchParams({ target: editor, threadId: first }))).json()).toEqual([]);
}, hostTimeout(60000));
