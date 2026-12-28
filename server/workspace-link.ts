import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SseFrames, sseFrameData } from "./drivers/sse-frames.ts";
import { localIndex } from "./directory-sync.ts";
import { directoryHint, searchLocal } from "./company-directory.ts";
import { canonicalTarget, isPublished, publishedTarget, agentResult, collaborationEvent, type ChatContext, type DirectoryEntry, type DirectoryQuery } from "../shared/company-directory.ts";
import type { AgentFlowEvent } from "../packages/phone-protocol/src/agent-flow.ts";
import type { CallingAgent } from "./call-identity.ts";
import type { Appointment } from "../shared/personal-plans.ts";
import type { Mailbox, PeerAction } from "./peer-exchange.ts";
import { z } from "zod";

export const companyOrigin = z.string().url().transform(value => new URL(value)).refine(url =>
  !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash &&
  (url.protocol === "https:" || (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))),
"Use a company HTTPS origin or a local HTTP server.").transform(url => url.origin);

export function directoryEndpoint(origin: string) {
  return origin === process.env.OMB_DIRECTORY_ORIGIN && process.env.OMB_DIRECTORY_INTERNAL || origin;
}

const credentials = z.object({ origin: companyOrigin, email: z.string().email().optional(), people: z.literal(true).optional(), cookie: z.string().regex(/^[\w-]+=omb_sess_[\w-]+$/) });
const flowTrace = collaborationEvent.omit({ target: true, readback: true }).array();
const directory = z.object({ agents: z.array(z.object({
  id: z.string().regex(/^[\w-]{1,128}$/), name: z.string(), capabilities: z.array(z.string()),
})) });

export interface PublishedPeer {
  published: true;
  id: string;
  name: string;
  botId: string;
}

export type WorkspaceLink = ReturnType<typeof directoryLink>;
type StreamEvent = (event: unknown) => void;
export type DirectoryRequest = (signal: AbortSignal, body?: object, path?: string, onEvent?: StreamEvent) => Promise<unknown>;

export function loadWorkspaceLink(dataDir: string) {
  const file = join(dataDir, "company-link.json");
  if (existsSync(file)) return connectWorkspace(JSON.parse(readFileSync(file, "utf8")), dataDir);
}

export function connectWorkspace(config: unknown, dataDir?: string) {
  const { origin, cookie, people, email } = credentials.parse(config);
  async function request(signal: AbortSignal, body?: object, path = "agents", onEvent?: StreamEvent) {
    const response = await fetch(directoryEndpoint(origin) + (path.startsWith("agents") || path === "worker" ? "/api/directory/" : "/api/company/") + path, {
      method: body ? "POST" : "GET", redirect: "error", signal,
      headers: { origin, cookie, accept: onEvent ? "text/event-stream" : "application/json", "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (response.status === 401 && !signal.aborted) link.expired?.();
    if (!response.ok) throw new Error(`Directory request failed (HTTP ${response.status}).`);
    if (!onEvent) return response.json();
    const frames = new SseFrames(2_000_000);
    const decoder = new TextDecoder();
    for await (const chunk of response.body!) {
      for (const frame of frames.push(decoder.decode(chunk, { stream: true }))) {
        const data = sseFrameData(frame);
        if (!data) continue;
        const packet = JSON.parse(data);
        if ("result" in packet) return packet.result;
        if ("event" in packet) onEvent(packet.event);
      }
    }
    throw new Error("Directory stream closed.");
  }
  const link: WorkspaceLink = directoryLink({ origin, cookie, people, email }, dataDir, request);
  return link;
}

export function directoryLink({ origin, cookie, people, email }: { origin: string; cookie: string; people?: boolean; email?: string }, dataDir: string | undefined, send: DirectoryRequest) {
  const lifetime = new AbortController();
  let online = false;
  const request: DirectoryRequest = async (signal, body, path, onEvent) => {
    lifetime.signal.throwIfAborted();
    const result = await send(AbortSignal.any([lifetime.signal, signal]), body, path, onEvent);
    lifetime.signal.throwIfAborted();
    return result;
  };
  const index = localIndex(dataDir, { origin, cookie: email ?? cookie }, (version, keys) =>
    request(AbortSignal.timeout(30000), keys && { keys }, "agents?index=" + version));
  function savedAgents(owner = "") {
    const saved = index.savedFor(owner);
    return [...index.rows.values()].flatMap(({ entry }) =>
      isPublished(entry) && entry.target && saved.has(entry.target)
        ? [{ id: entry.target, name: entry.name, workspace: entry.owner?.name, description: entry.capabilities.join(" · "), online: entry.online, published: true }]
        : []);
  }
  const exchange = people ? async (action?: PeerAction) => await request(AbortSignal.timeout(8000), action, "exchanges?active") as Mailbox : undefined;
  const members = () => request(AbortSignal.timeout(5000), undefined, "exchanges?directory") as Promise<Mailbox>;
  return {
    origin, email, signal: lifetime.signal,
    expired: undefined as (() => void) | undefined,
    get online() { return online; },
    close() { lifetime.abort(); index.close(); },
    async offline() {
      if (people) await send(AbortSignal.timeout(2000), {}, "exchanges?offline");
    },
    async logout() {
      return request(AbortSignal.timeout(5000), {}, "agents/logout").then(() => true, () => false);
    },
    exchange, members, chats: index.chats, savedFor: index.savedFor, history: index.history,
    worker: (body: object, signal: AbortSignal, onEvent?: StreamEvent) => request(signal, body, "worker", onEvent),
    people: people ? async () => await request(AbortSignal.timeout(8000), undefined, "people") as { items: { booked?: Appointment }[] } : undefined,
    savedAgents,
    personLabel({ id, name, department }: Mailbox["people"][number]) {
      for (const { entry } of index.rows.values()) {
        if (entry.kind === "person" && entry.owner?.email !== id && entry.name.toLowerCase() === name.toLowerCase()) {
          return [name, department, id].filter(Boolean).join(" · ");
        }
      }
      return name;
    },
    sharedBy(email: string) {
      return [...index.rows.values()].flatMap(({ entry }) =>
        entry.owner?.email === email && entry.target && entry.online !== false ? [entry] : []);
    },
    fieldHints(question: string, source: PublishedPeer, { missing, excerpts, trace }: z.infer<typeof agentResult>) {
      if (!missing?.length || !excerpts?.length) return [];
      const hints = new Map<string, { name: string; description: string }>();
      for (const field of missing) {
        if (!question.includes(field) || excerpts.some(text => text.includes(field))) continue;
        const matches = [...index.rows.values()].filter(({ entry }) =>
          isPublished(entry) && entry.online !== false && entry.capabilities.some(c => c.includes(field)));
        if (matches.length !== 1) continue;
        const { entry } = matches[0]!;
        const target = canonicalTarget(entry.target!);
        if (target === publishedTarget(source.botId) || trace?.some(e => e.event === "execute" && e.target === target)) continue;
        hints.set(target, { name: entry.name, description: entry.capabilities.find(c => c.includes(field))! });
      }
      return [...hints.values()];
    },
    recordHint: (text: string, named: boolean) => directoryHint(index.rows.values(), index.savedFor(""), text, named),
    mentionedPeople(text: string, namesake?: string) {
      const query = text.toLowerCase();
      const byName = new Map<string, NonNullable<DirectoryEntry["owner"]>[]>();
      for (const { entry } of index.rows.values()) {
        if (entry.kind !== "person" || !entry.owner || entry.owner.official) continue;
        const { name, email } = entry.owner;
        const key = name.toLowerCase();
        if (key !== namesake?.toLowerCase() && !query.includes(email.toLowerCase()) && !(key && query.includes(key))) continue;
        const group = byName.get(key) ?? [];
        group.push(entry.owner);
        byName.set(key, group);
      }
      const mentions: { name: string; email?: string }[] = [];
      for (const group of byName.values()) {
        const matches = group.filter(p => group.length === 1 || query.includes(p.email.toLowerCase()) ||
          (p.department && query.includes(p.department.toLowerCase()) && !group.some(q => q !== p && q.department === p.department)));
        if (!matches.length) mentions.push({ name: group[0]!.name });
        for (const { name, email } of matches) mentions.push({ name, email });
      }
      return mentions;
    },
    get(id: string): PublishedPeer | undefined {
      const target = canonicalTarget("remote-" + id);
      const service = [...index.rows.values()].find(({ entry }) => isPublished(entry) && canonicalTarget(entry.target!) === target)?.entry;
      if (service) return { published: true, id, botId: target.slice("remote-workspace-".length), name: service.name };
    },
    publish: undefined as (() => Promise<void>) | undefined,
    async sync(onChanged?: () => void) {
      const before = JSON.stringify(savedAgents());
      try {
        await this.publish?.();
        await index.refresh();
        online = true;
      } catch (error) {
        online = false;
        throw error;
      }
      if (before !== JSON.stringify(savedAgents())) onChanged?.();
    },
    async pin(target: string, saved: boolean, owner = "") {
      target = canonicalTarget(target);
      await index.refresh();
      if (![...index.rows.values()].some(({ entry }) => isPublished(entry) && entry.target === target)) return false;
      index.pin(target, saved, owner);
      await this.publish?.();
      return true;
    },
    async search(input: DirectoryQuery & { suggestNames?: boolean }, refresh = false, owner = "") {
      if (!index.ready || refresh) await index.refresh();
      return searchLocal({ rows: index.rows, semantic: index.semantic, saved: index.savedFor(owner) }, input);
    },
    async list() {
      const [raw, contacts] = await Promise.all([request(AbortSignal.timeout(5000)), people ? members() : undefined]);
      const { agents } = directory.parse(raw);
      const services = agents.map(({ id, name, capabilities }) => ({ id: publishedTarget(id).slice(7), name, capabilities }));
      const colleagues = (contacts?.people ?? []).flatMap(({ id, name, capabilities, direct }) => {
        const target = "person-" + Buffer.from(id).toString("base64url");
        return [
          ...(capabilities.length ? [{ id: target, name, capabilities }] : []),
          ...(direct ?? []).map(g => ({ id: target + "." + g.id, name, capabilities: [g.description] })),
        ];
      });
      return [...services, ...colleagues];
    },
    async query(peer: PublishedPeer, message: string, signal: AbortSignal, taskId?: string, caller?: CallingAgent, stream?: {
      history?: ChatContext;
      onText?: (delta: string) => void;
      onFlow(trace: AgentFlowEvent[]): void;
    }) {
      const data = await request(AbortSignal.any([signal, AbortSignal.timeout(125_000)]), { botId: peer.botId, message, taskId, caller, history: stream?.history },
        stream ? (stream.onText ? "agents?flow=all" : "agents?flow=only") : "agents", stream && (event => {
          if (typeof event === "string") stream.onText?.(event);
          else stream.onFlow(flowTrace.parse(event));
        }));
      const result = agentResult.parse(data);
      if (result.trace?.length) {
        index.record(result.trace, taskId);
        stream?.onFlow(result.trace.map(({ target: _target, readback: _readback, ...event }) => event));
      }
      return result;
    },
  };
}
