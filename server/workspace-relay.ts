import { callIdentity } from "./call-identity.ts";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { fingerprint } from "./capability-sharing.ts";
import { agentReply, chatContext, directoryEntry, publishedTarget, type AgentReply } from "../shared/company-directory.ts";
import { capabilities, ServiceError, type Assignment, type Assistance, type workspaceAgents } from "./routes/workspace-agents.ts";
import type { WorkspaceLink } from "./workspace-link.ts";

const listing = z.object({
  botId: z.string().regex(/^[\w-]{1,128}$/), name: z.string().min(1), capabilities,
  revision: z.string(), online: z.boolean(), saved: z.array(z.string()),
});
const id = z.string().uuid();
export const workerAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("poll"), agents: listing.array() }),
  z.object({ action: z.literal("find"), id, query: z.string().min(1).max(200) }),
  z.object({ action: z.literal("ask"), id, target: z.string(), withEvidence: z.literal(true).optional(), question: z.string().trim().min(1).max(20000) }),
  agentReply.extend({ action: z.literal("reply"), id }),
  z.object({ action: z.literal("failed"), id }),
]);
const delivery = z.object({
  active: id.array(),
  jobs: z.array(z.object({
    id, identity: callIdentity.optional(), expires: z.number(), botId: z.string(), revision: z.string(), email: z.string(), message: z.string(),
    history: chatContext.optional(), direct: z.boolean(), canAsk: z.boolean(), known: directoryEntry.array(),
  })),
});

type AssignmentCandidates = (saved: Set<string>) => Assistance["known"];

export function workspaceRelay() {
  const providers = new Map<string, { session: string; email: string; seen: number; agent: z.infer<typeof listing> }>();
  const pending = new Map<string, {
    session: string; job: Assignment; expires: number; help: Omit<Assistance, "known">; candidates: AssignmentCandidates; delivered: boolean;
    resolve(reply: AgentReply): void; reject(e: Error): void;
  }>();

  async function processAction(session: string, email: string, input: z.infer<typeof workerAction>) {
    if (input.action === "poll") {
      const seen = Date.now();
      const updates = new Map(input.agents.map(agent => [publishedTarget(fingerprint([email, agent.botId])), agent]));
      for (const [target, p] of providers) {
        if (p.session === session && !updates.has(target)) providers.delete(target);
      }
      for (const [target, agent] of updates) providers.set(target, { session, email, seen, agent });
      const jobs = [];
      const active = [];
      for (const [id, p] of pending) {
        if (p.session !== session) continue;
        active.push(id);
        if (p.delivered) continue;
        p.delivered = true;
        const item = input.agents.find(a => a.botId === p.job.botId && a.revision === p.job.revision);
        if (!item) {
          p.reject(new ServiceError(404, "Publication withdrawn."));
          continue;
        }
        jobs.push({ id, expires: p.expires, ...p.job, known: p.candidates(new Set(item.saved)) });
      }
      return { jobs, active };
    }
    const item = pending.get(input.id);
    if (!item || item.session !== session || !item.delivered) throw new ServiceError(404, "Assignment unavailable.");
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

  function dispatch(session: string, job: Assignment, help: Omit<Assistance, "known">, candidates: AssignmentCandidates, expires: number, signal: AbortSignal) {
    signal.throwIfAborted();
    const id = randomUUID();
    const promise = new Promise<AgentReply>((resolve, reject) => {
      pending.set(id, { session, job, help, candidates, expires, delivered: false, resolve, reject });
    });
    const cancel = () => pending.get(id)?.reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    return promise.finally(() => {
      pending.delete(id);
      signal.removeEventListener("abort", cancel);
    });
  }
  return { providers, processAction, dispatch };
}

export function serveWorkspace(link: WorkspaceLink, agents: ReturnType<typeof workspaceAgents>, owner: (botId: string) => string) {
  const running = new Map<string, AbortController>();
  let published = false;
  let polling: Promise<void> | undefined;
  async function execute({ id, expires, known, ...job }: z.infer<typeof delivery>["jobs"][number]) {
    const controller = new AbortController();
    running.set(id, controller);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(Math.max(0, expires - Date.now()))]);
    try {
      const reply = await agents.run(job, {
        known,
        find: async query => directoryEntry.array().parse(await link.worker({ action: "find", id, query }, signal)),
        ask: async (target, question) => {
          const result = await link.worker({ action: "ask", id, target, question, withEvidence: true }, signal);
          return agentReply.parse(typeof result === "string" ? { reply: result } : result);
        },
      }, signal);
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
  async function poll() {
    const items = agents.catalog();
    if (!items.length && !published && !running.size) return;
    const result = delivery.parse(await link.worker({
      action: "poll", agents: items.map(item => ({ ...item, saved: [...link.savedFor(owner(item.botId))] })),
    }, AbortSignal.timeout(8000)));
    published = !!items.length;
    for (const [id, controller] of running) if (!result.active.includes(id)) controller.abort();
    for (const job of result.jobs) void execute(job).catch(e => console.warn("Workspace reply failed", e.message));
  }
  const refresh = () => polling ??= poll().finally(() => { polling = undefined; });
  const update = () => void refresh().catch(e => console.warn("Workspace sync failed", e.message));
  update();
  setInterval(update, 2000).unref();
  return refresh;
}
