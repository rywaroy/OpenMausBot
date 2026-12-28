import { randomUUID } from "node:crypto";
import { callingAgent, type CallIdentity } from "../call-identity.ts";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { canonicalTarget, chatContext, directoryQuery, member, publishedTarget, type AgentReply, type CollaborationEvent, type DirectoryEntry } from "../../shared/company-directory.ts";
import { publishedAlias } from "../directory-turn.ts";
import { searchDirectory } from "../company-directory.ts";
import { directoryLink, type WorkspaceLink } from "../workspace-link.ts";
import { batchQuery, directoryIndex } from "../directory-sync.ts";
import { openSseHeartbeat } from "../sse-fanout.ts";
import { workerAction, workspaceRelay } from "../workspace-relay.ts";
import { PASS, type RouteHandler } from "./pass.ts";
import { ServiceError } from "../directory-contract.ts";
import type { Assistance, workspaceAgents } from "./workspace-agents.ts";

const query = z.object({ history: chatContext.optional(), caller: callingAgent.optional(), taskId: z.string().min(1).max(180).optional(), botId: z.string(), message: z.string().trim().min(1).max(20000) }).strict();
const maxDepth = 5;
const maxRequests = 10;
type Provider = ReturnType<ReturnType<typeof workspaceAgents>["catalog"]>[number] & {
  target: string; workspace: DirectoryEntry["owner"]; session?: string; saved: Set<string>;
};

export function agentDirectory(deps: {
  dataDir: string;
  live(session: string): boolean;
  people(email: string): DirectoryEntry[];
  revoke(id: string, email: string): void;
  agents?: ReturnType<typeof workspaceAgents>;
  visible?(email: string, id: string): boolean;
  owner?(botId: string): string;
}) {
  const index = directoryIndex(deps.dataDir);
  const relay = workspaceRelay();
  const roster = join(deps.dataDir, "company-people.json");
  const profile = join(deps.dataDir, "workspace.json");
  const profileSchema = member.extend({ employeeId: z.string().trim().min(1).optional() });
  const localOwner = existsSync(profile) ? profileSchema.parse(JSON.parse(readFileSync(profile, "utf8"))) : undefined;
  const tasks = new Map<string, { traceId: string; deadline: AbortSignal; expires: number; requests: Set<string> }>();
  const local: WorkspaceLink = directoryLink({ origin: "local", cookie: "" }, deps.dataDir,
    (signal, body, path = "agents", onText) => request(undefined, false, new URL(path, "http://localhost"), body, signal, onText));

  const readMembers = () => existsSync(roster) ? profileSchema.array().parse(JSON.parse(readFileSync(roster, "utf8"))) : [];
  function providers(email?: string, members = readMembers()) {
    const items: Provider[] = (deps.agents?.catalog() ?? []).filter(a => !email || deps.visible!(email, a.botId)).map(a => ({
      ...a, target: publishedTarget(a.botId), workspace: localOwner && member.parse(localOwner),
      saved: local.savedFor(deps.owner!(a.botId)),
    }));
    for (const [target, provider] of relay.providers) {
      const { agent, session, email: owner } = provider;
      const workspace = member.parse(members.find(m => m.email === owner) ?? { name: owner, email: owner });
      items.push({ ...agent, workspace, session, target, saved: new Set(agent.saved) });
    }
    return items;
  }
  const entry = (p: Provider): DirectoryEntry => ({
    kind: "agent", name: p.name, owner: p.workspace, target: p.target, capabilities: p.capabilities, online: p.online,
  });

  async function request(email: string | undefined, people: boolean, url: URL, body: unknown, abort: AbortSignal, send?: (event: unknown) => void) {
    const members = readMembers();
    const visible = providers(email, members);
    if (url.searchParams.has("index") || url.searchParams.has("directory")) {
      const entries = visible.map(entry);
      if (email && people) entries.push(...deps.people(email));
      const version = url.searchParams.get("index");
      if (version !== null) return index.sync(entries, version, body ? batchQuery.parse(body).keys : undefined);
      return searchDirectory(entries, directoryQuery.parse(Object.fromEntries(url.searchParams)));
    }
    if (body === undefined) return { agents: visible.map(p => ({
      id: p.target.slice("remote-workspace-".length), name: p.name, capabilities: p.capabilities,
    })) };
    const input = query.parse(body);
    const key = input.taskId && JSON.stringify([email, input.taskId]);
    const task = (key ? tasks.get(key) : undefined) ?? {
      traceId: randomUUID(), deadline: AbortSignal.timeout(120000), expires: Date.now() + 120000, requests: new Set<string>(),
    };
    if (key && !tasks.has(key)) {
      tasks.set(key, task);
      task.deadline.addEventListener("abort", () => tasks.delete(key), { once: true });
    }
    const signal = AbortSignal.any([abort, task.deadline]);
    const trace: CollaborationEvent[] = [];
    const progress = () => {
      if (trace.length > 1 && url.searchParams.has("flow")) send?.(trace);
    };
    const principal = email ? members.find(m => m.email === email) ?? { email, name: email } : localOwner;
    async function execute(target: string, message: string, ancestors: string[], previous?: CallIdentity["executor"]): Promise<AgentReply> {
      signal.throwIfAborted();
      const agent = providers(email).find(p => p.target === target);
      if (!agent) throw new ServiceError(404, "Agent unavailable.");
      if (!agent.online) throw new ServiceError(503, "Agent offline.");
      if (ancestors.includes(target)) return { reply: "Delegation declined: this agent is already working on this branch. Report the missing information." };
      const key = JSON.stringify([target, message.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ")]);
      if (task.requests.has(key)) return { reply: "This same request was already delegated. Use the existing evidence and report any gaps." };
      const depth = ancestors.length + 1;
      if (depth > maxDepth || task.requests.size >= maxRequests) return { reply: "Collaboration budget reached. Return partial findings and remaining gaps." };
      task.requests.add(key);
      const event = { agent: agent.name, workspace: agent.workspace?.name, depth, target };
      const execution: CollaborationEvent = { ...event, event: "execute" };
      trace.push(execution);
      progress();
      const path = [...ancestors, target];
      const entries = visible.filter(p => p.online && !path.includes(p.target)).map(entry);
      const executor = { workspaceId: agent.workspace?.email ?? "local", agentId: agent.botId, name: agent.name };
      const identity: CallIdentity | undefined = principal && {
        user: { email: principal.email, name: principal.name, department: principal.department, employeeId: principal.employeeId },
        caller: previous ?? { workspaceId: principal.email, ...input.caller },
        executor, traceId: task.traceId, depth,
      };
      const job = {
        identity,
        botId: agent.botId, revision: agent.revision, email: email ?? localOwner?.email ?? "owner@localhost.local",
        message, history: depth === 1 ? input.history : undefined, direct: depth === 1, canAsk: depth < maxDepth && task.requests.size < maxRequests,
      };
      const published = () => providers(email).some(p => p.target === target && p.revision === agent.revision);
      const help: Assistance = {
        known: entries.filter(e => agent.saved.has(e.target!)),
        onText: depth === 1 && send && url.searchParams.get("flow") !== "only" ? delta => { if (published()) send(delta); } : undefined,
        find: async query => {
          const page = await index.search(entries, directoryQuery.parse({ query, semantic: true, limit: 6 }), agent.saved);
          trace.push({ ...event, event: page.entries.some(e => e.similarity !== undefined) ? "semantic" : "keyword", matches: page.entries.map(e => e.name) });
          progress();
          return page.entries;
        },
        ask: async (id, question) => {
          if (!/^@?d-/.test(id)) return execute(canonicalTarget(id), question, path, executor);
          const alias = id.replace(/^d-/, "@d-");
          const matches = visible.filter(p => publishedAlias(p.target) === alias);
          if (matches.length !== 1 || !input.message.includes(alias)) throw new ServiceError(404, "Unknown directory alias.");
          return execute(matches[0]!.target, question, path, executor);
        },
      };
      const reply = agent.session
        ? await relay.dispatch(agent.session, job, help, task.expires, signal)
        : await deps.agents!.run(job, help, signal);
      if (!published()) throw new ServiceError(404, "Publication changed.");
      if (reply.readback) execution.readback = reply.readback;
      if (depth > 1) {
        execution.finished = true;
        progress();
      }
      return reply;
    }
    const reply = await execute(publishedTarget(input.botId), input.message, []);
    return { ...reply, trace };
  }

  const route: RouteHandler = async ({ path, method, req, auth, readBody, json, res, url }) => {
    if (path === "/api/directory/agents/logout" && method === "POST") {
      if (auth.kind !== "session" || !auth.session.companyLink || !auth.session.email) return json(res, 403, { error: "Workspace link required." });
      deps.revoke(auth.session.id, auth.session.email);
      relay.disconnect(auth.session.id);
      return json(res, 200, { ok: true });
    }
    if (path !== "/api/directory/agents" && path !== "/api/company/agents" && path !== "/api/directory/worker") return PASS;
    if (auth.kind !== "session" || !auth.session.email) return json(res, 403, { error: "Sign in to the directory." });
    if (method !== "POST" && method !== "GET") return json(res, 405, { error: "Use GET or POST." });
    const { email, companyLink, id } = auth.session;
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    function stream() {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
      res.flushHeaders();
      const close = openSseHeartbeat(res, { everyMs: 15000, live: () => deps.live(id), onClose: () => controller.abort() });
      res.once("close", close);
      return (event: unknown) => res.write(`data: ${JSON.stringify({ event })}\n\n`);
    }
    try {
      if (path === "/api/directory/worker") {
        if (!companyLink || method !== "POST") return json(res, 403, { error: "Workspace link required." });
        const input = workerAction.parse(await readBody(req, 1024 * 1024));
        if (input.action === "watch") return relay.watch(id, email, input.agents, stream(), controller.signal);
        return json(res, 200, await relay.processAction(id, email, input));
      }
      const body = method === "POST" ? await readBody(req, 128 * 1024) : undefined;
      const send = body && req.headers.accept === "text/event-stream" ? stream() : undefined;
      const result = await request(email, companyLink === "people", url, body, controller.signal, send);
      if (send) res.end(`data: ${JSON.stringify({ result })}\n\n`);
      else json(res, 200, result);
    } catch (error) {
      if (res.headersSent) { res.end(); return; }
      if (error instanceof ServiceError) return json(res, error.status, { error: error.message });
      if (error instanceof z.ZodError) return json(res, 400, { error: "Invalid directory request." });
      console.warn("Delegation failed", error instanceof Error ? error.name : "unknown");
      return json(res, 502, { error: "Agent could not answer." });
    }
  };
  return { route, local, disconnect: relay.disconnect };
}
