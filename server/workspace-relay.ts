import { callIdentity } from "./call-identity.ts";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { capabilities, fingerprint, ServiceError } from "./directory-contract.ts";
import { agentReply, chatContext, directoryEntry, publishedTarget, type AgentReply } from "../shared/company-directory.ts";
import type { Assignment, Assistance, workspaceAgents } from "./routes/workspace-agents.ts";
import type { WorkspaceLink } from "./workspace-link.ts";

const listing = z.object({
  botId: z.string().regex(/^[\w-]{1,128}$/), name: z.string().min(1), capabilities,
  revision: z.string(), online: z.boolean(), saved: z.array(z.string()),
});
const id = z.string().uuid();
export const workerAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("watch"), agents: listing.array() }),
  z.object({ action: z.literal("publish"), agents: listing.array() }),
  z.object({ action: z.literal("delta"), id, text: z.string() }),
  z.object({ action: z.literal("find"), id, query: z.string().min(1).max(200) }),
  z.object({ action: z.literal("ask"), id, target: z.string(), withEvidence: z.literal(true).optional(), question: z.string().trim().min(1).max(20000) }),
  agentReply.extend({ action: z.literal("reply"), id }),
  z.object({ action: z.literal("failed"), id }),
]);
const assignment = z.object({
  id, identity: callIdentity.optional(), expires: z.number(), botId: z.string(), revision: z.string(), email: z.string(), message: z.string(),
  history: chatContext.optional(), direct: z.boolean(), canAsk: z.boolean(), known: directoryEntry.array(),
});
const delivery = z.union([z.object({ cancel: id }), assignment]);

export function workspaceRelay() {
  const streams = new Map<string, (event: z.infer<typeof delivery>) => void>();
  const providers = new Map<string, { session: string; email: string; agent: z.infer<typeof listing> }>();
  const pending = new Map<string, {
    session: string; help: Assistance;
    resolve(reply: AgentReply): void; reject(e: Error): void;
  }>();

  function publish(session: string, email: string, agents: z.infer<typeof listing>[]) {
    for (const [target, p] of providers) if (p.session === session) providers.delete(target);
    for (const agent of agents) providers.set(publishedTarget(fingerprint([email, agent.botId])), { session, email, agent });
  }

  function watch(session: string, email: string, agents: z.infer<typeof listing>[], send: (event: z.infer<typeof delivery>) => void, signal: AbortSignal) {
    streams.set(session, send);
    publish(session, email, agents);
    signal.addEventListener("abort", () => {
      if (streams.get(session) !== send) return;
      streams.delete(session);
      for (const p of providers.values()) if (p.session === session) p.agent.online = false;
      for (const p of pending.values()) if (p.session === session) p.reject(new ServiceError(503, "Agent offline."));
    }, { once: true });
  }

  async function processAction(session: string, email: string, input: Exclude<z.infer<typeof workerAction>, { action: "watch" }>) {
    if (input.action === "publish") {
      publish(session, email, input.agents);
      return { ok: true };
    }
    const item = pending.get(input.id);
    if (!item || item.session !== session) throw new ServiceError(404, "Assignment unavailable.");
    if (input.action === "delta") {
      item.help.onText?.(input.text);
      return { ok: true };
    }
    if (input.action === "find") return item.help.find(input.query);
    if (input.action === "ask") {
      const result = await item.help.ask(input.target, input.question);
      return input.withEvidence ? result : result.reply;
    }
    if (input.action === "reply") item.resolve({ reply: input.reply, readback: input.readback, excerpts: input.excerpts, missing: input.missing });
    else item.reject(new ServiceError(502, "Provider failed."));
    pending.delete(input.id);
    return { ok: true };
  }

  function dispatch(session: string, job: Assignment, help: Assistance, expires: number, signal: AbortSignal) {
    signal.throwIfAborted();
    const send = streams.get(session);
    if (!send) throw new ServiceError(503, "Agent offline.");
    const id = randomUUID();
    const promise = new Promise<AgentReply>((resolve, reject) => {
      pending.set(id, { session, help, resolve, reject });
      send({ id, expires, ...job, known: help.known });
    });
    const cancel = () => {
      send({ cancel: id });
      pending.get(id)?.reject(signal.reason);
    };
    signal.addEventListener("abort", cancel, { once: true });
    return promise.finally(() => {
      pending.delete(id);
      signal.removeEventListener("abort", cancel);
    });
  }
  function disconnect(session: string) {
    streams.delete(session);
    publish(session, "", []);
    for (const task of pending.values()) if (task.session === session) task.reject(new ServiceError(503, "Signed out."));
  }
  return { providers, watch, processAction, dispatch, disconnect };
}

export function serveWorkspace(link: WorkspaceLink, agents: ReturnType<typeof workspaceAgents>, owner: (botId: string) => string) {
  const running = new Map<string, AbortController>();
  async function execute({ id, expires, known, ...job }: z.infer<typeof assignment>) {
    const controller = new AbortController();
    running.set(id, controller);
    const signal = AbortSignal.any([link.signal, controller.signal, AbortSignal.timeout(Math.max(0, expires - Date.now()))]);
    let buffer = "";
    let sending: Promise<void> | undefined;
    let failed: unknown;
    async function flush() {
      while (buffer) {
        const text = buffer;
        buffer = "";
        await link.worker({ action: "delta", id, text }, signal);
      }
      sending = undefined;
    }
    try {
      const reply = await agents.run(job, {
        onText: job.history && (delta => {
          buffer += delta;
          sending ??= flush().catch(error => { failed = error; });
        }),
        known,
        find: async query => directoryEntry.array().parse(await link.worker({ action: "find", id, query }, signal)),
        ask: async (target, question) => {
          const result = await link.worker({ action: "ask", id, target, question, withEvidence: true }, signal);
          return agentReply.parse(typeof result === "string" ? { reply: result } : result);
        },
      }, signal);
      await sending;
      if (failed) throw failed;
      await link.worker({ action: "reply", id, ...reply }, signal);
    } catch (error) {
      if (!signal.aborted) {
        console.warn("Workspace assignment failed", job.botId, error instanceof Error ? error.name : "unknown");
        await link.worker({ action: "failed", id }, signal);
      }
    } finally {
      running.delete(id);
    }
  }
  let published = "";
  async function update() {
    if (link.signal.aborted) return;
    const items = agents.catalog().map(item => ({ ...item, saved: [...link.savedFor(owner(item.botId))] }));
    const version = JSON.stringify(items);
    if (version === published || (!published && !items.length)) return;
    if (published) {
      await link.worker({ action: "publish", agents: items }, AbortSignal.timeout(8000));
      published = version;
      return;
    }
    published = version;
    void link.worker({ action: "watch", agents: items }, link.signal, event => {
      const item = delivery.parse(event);
      if ("cancel" in item) running.get(item.cancel)?.abort();
      else void execute(item).catch(e => console.warn("Workspace reply failed", e.message));
    }).catch(error => {
      if (link.signal.aborted) return;
      published = "";
      for (const controller of running.values()) controller.abort();
      console.warn("Workspace stream closed", error.message);
      setTimeout(update, 2000).unref();
    });
  }
  link.publish = update;
  return () => running.size > 0;
}
