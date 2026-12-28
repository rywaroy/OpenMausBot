import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ChatContext, DirectoryThread, SavedAgent } from "../shared/company-directory.ts";
import { redactSecretsInText } from "./redact.ts";
import type { RouteContext } from "./routes/pass.ts";
import type { WorkspaceLink } from "./workspace-link.ts";

const target = z.string().startsWith("remote-workspace-");
const address = z.object({ target, threadId: z.string().uuid() });
const historyQuery = address.extend({ action: z.literal("history").default("history") });
const action = z.discriminatedUnion("action", [
  address.extend({ action: z.literal("send"), message: z.string().trim().min(1).max(20000) }),
  address.extend({ action: z.literal("read"), through: z.number().int().positive() }),
  z.object({ action: z.literal("pin"), target, pinned: z.boolean() }),
]);

interface ChatHandler {
  (ctx: RouteContext, company: WorkspaceLink): Promise<void>;
}

export function directoryChats(db: DatabaseSync): ChatHandler {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_turns (
      id INTEGER PRIMARY KEY, viewer TEXT, target TEXT, threadId TEXT, at INTEGER,
      message TEXT NOT NULL, reply TEXT, unread INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS chat_threads ON chat_turns(viewer, target, threadId, id);
    CREATE TABLE IF NOT EXISTS chat_pins (viewer TEXT, target TEXT, PRIMARY KEY(viewer, target));
  `);
  const threads = db.prepare(`
    SELECT first.target, first.threadId, substr(first.message, 1, 48) AS title, last.id AS lastId,
           last.reply IS NULL AS unanswered, latest.unread
    FROM (SELECT min(id) AS start, max(id) AS end, max(unread) AS unread
          FROM chat_turns WHERE viewer = ? GROUP BY target, threadId) latest
    JOIN chat_turns first ON first.id = latest.start JOIN chat_turns last ON last.id = latest.end
    ORDER BY last.id DESC`);
  const turns = db.prepare("SELECT id, at, message, reply FROM chat_turns WHERE viewer=? AND target=? AND threadId=? ORDER BY id");
  const recent = db.prepare("SELECT message, reply FROM chat_turns WHERE viewer=? AND target=? AND threadId=? AND reply IS NOT NULL ORDER BY id DESC LIMIT 12");
  const pending = new Map<string, number>();

  return async function chat(ctx: RouteContext, company: WorkspaceLink): Promise<void> {
    const { res, json, method, auth, url } = ctx;
    const viewer = auth.kind === "session" ? auth.session.email ?? "" : "";
    res.setHeader("Cache-Control", "private, no-store");
    const agents = company.savedAgents();
    if (method === "GET" && !url.searchParams.has("target")) {
      const pinned = new Set(db.prepare("SELECT target FROM chat_pins WHERE viewer=?").all(viewer).map(row => row.target));
      const roster = new Map<string, SavedAgent>(agents.map(agent => [agent.id, { ...agent, pinned: pinned.has(agent.id), threads: [] }]));
      const working = new Set(pending.values());
      for (const row of threads.all(viewer)) {
        const thread: DirectoryThread = {
          threadId: String(row.threadId), title: String(row.title), lastId: Number(row.lastId), unread: Boolean(row.unread),
          status: working.has(Number(row.lastId)) ? "working" : row.unanswered ? "failed" : "done",
        };
        roster.get(String(row.target))?.threads.push(thread);
      }
      return json(res, 200, [...roster.values()].sort((a, b) => Number(b.pinned) - Number(a.pinned) ||
        (b.threads[0]?.lastId ?? 0) - (a.threads[0]?.lastId ?? 0)));
    }
    const parsed = method === "GET"
      ? historyQuery.safeParse(Object.fromEntries(url.searchParams))
      : action.safeParse(await ctx.readBody(ctx.req, 128 * 1024));
    if (!parsed.success) return json(res, 400, { error: "Invalid chat request." });
    const input = parsed.data;
    const agent = agents.find(a => a.id === input.target);
    if (!agent) return json(res, 404, { error: "Saved agent unavailable." });
    if (input.action === "pin") {
      db.prepare(input.pinned ? "INSERT OR IGNORE INTO chat_pins VALUES (?,?)" : "DELETE FROM chat_pins WHERE viewer=? AND target=?").run(viewer, agent.id);
      return json(res, 200, { ok: true });
    }
    const scope = [viewer, agent.id, input.threadId];
    if (input.action === "history") return json(res, 200, turns.all(...scope));
    if (input.action === "read") {
      db.prepare("UPDATE chat_turns SET unread=0 WHERE viewer=? AND target=? AND threadId=? AND id<=?").run(...scope, input.through);
      return json(res, 200, { ok: true });
    }
    const key = JSON.stringify(scope);
    if (pending.has(key)) return json(res, 409, { error: "Agent is responding." });
    const peer = company.get(agent.id.slice("remote-".length));
    if (!peer || agent.online === false) return json(res, 503, { error: "Agent offline." });
    const history: ChatContext = [];
    let remaining = 12000;
    for (const row of recent.all(...scope)) {
      const message = String(row.message), reply = String(row.reply);
      if (message.length + reply.length > remaining) {
        const split = Math.min(message.length, Math.max(remaining - reply.length, Math.floor(remaining / 2)));
        history.unshift({ message: message.slice(0, split), reply: reply.slice(0, remaining - split) });
        break;
      }
      history.unshift({ message, reply });
      remaining -= message.length + reply.length;
      if (!remaining) break;
    }
    const message = redactSecretsInText(input.message);
    const id = Number(db.prepare("INSERT INTO chat_turns(viewer,target,threadId,at,message) VALUES (?,?,?,?,?)").run(...scope, Date.now(), message).lastInsertRowid);
    pending.set(key, id);
    void company.query(peer, message, AbortSignal.timeout(125000), randomUUID(), undefined, history)
      .then(result => db.prepare("UPDATE chat_turns SET reply=?, unread=1 WHERE id=?").run(redactSecretsInText(result.reply), id))
      .catch(error => console.warn("Directory chat failed", error.message))
      .finally(() => pending.delete(key));
    return json(res, 202, { id });
  };
}
