import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { localIndex } from "./directory-sync.ts";
import { directoryHint, searchLocal } from "./company-directory.ts";
import { canonicalTarget, isPublished, publishedTarget, agentResult, type DirectoryQuery } from "../shared/company-directory.ts";
import type { Appointment } from "../shared/personal-plans.ts";
import type { Mailbox, PeerAction } from "./peer-exchange.ts";
import { z } from "zod";

export const companyOrigin = z.string().url().transform(value => new URL(value)).refine(url =>
  !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash &&
  (url.protocol === "https:" || (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))),
"Use a company HTTPS origin or a local HTTP server.").transform(url => url.origin);

const credentials = z.object({ origin: companyOrigin, people: z.literal(true).optional(), cookie: z.string().regex(/^[\w-]+=omb_sess_[\w-]+$/) });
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
export type DirectoryRequest = (signal: AbortSignal, body?: object, path?: string) => Promise<unknown>;

export function loadWorkspaceLink(dataDir: string) {
  const file = join(dataDir, "company-link.json");
  if (existsSync(file)) return connectWorkspace(JSON.parse(readFileSync(file, "utf8")), dataDir);
}

export function connectWorkspace(config: unknown, dataDir?: string) {
  const { origin, cookie, people } = credentials.parse(config);
  async function request(signal: AbortSignal, body?: object, path = "agents") {
    const response = await fetch(origin + (path.startsWith("agents") || path === "worker" ? "/api/directory/" : "/api/company/") + path, {
      method: body ? "POST" : "GET", redirect: "error", signal,
      headers: { origin, cookie, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`Directory request failed (HTTP ${response.status}).`);
    return response.json();
  }
  return directoryLink({ origin, cookie, people }, dataDir, request);
}

export function directoryLink({ origin, cookie, people }: { origin: string; cookie: string; people?: boolean }, dataDir: string | undefined, request: DirectoryRequest) {
  const index = localIndex(dataDir, { origin, cookie }, (version, keys) =>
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
    exchange, members, savedFor: index.savedFor, history: index.history,
    worker: (body: object, signal: AbortSignal) => request(signal, body, "worker"),
    people: people ? async () => await request(AbortSignal.timeout(8000), undefined, "people") as { items: { booked?: Appointment }[] } : undefined,
    savedAgents,
    sharedBy(email: string) {
      return [...index.rows.values()].flatMap(({ entry }) =>
        entry.owner?.email === email && entry.target && entry.online !== false ? [entry] : []);
    },
    recordHint: (text: string) => directoryHint(index.rows.values(), index.savedFor(""), text),
    mentionedPeople(text: string) {
      const mentions = [];
      const query = text.toLowerCase();
      for (const { entry } of index.rows.values()) {
        if (entry.kind !== "person" || !entry.owner || entry.owner.official) continue;
        const { name, email } = entry.owner;
        if (query.includes(email.toLowerCase()) || (name && query.includes(name.toLowerCase()))) mentions.push({ name, email });
      }
      return mentions;
    },
    get(id: string): PublishedPeer | undefined {
      const target = canonicalTarget("remote-" + id);
      const service = [...index.rows.values()].find(({ entry }) => isPublished(entry) && canonicalTarget(entry.target!) === target)?.entry;
      if (service) return { published: true, id, botId: target.slice("remote-workspace-".length), name: service.name };
    },
    sync: index.refresh,
    async pin(target: string, saved: boolean, owner = "") {
      target = canonicalTarget(target);
      await index.refresh();
      if (![...index.rows.values()].some(({ entry }) => isPublished(entry) && entry.target === target)) return false;
      index.pin(target, saved, owner);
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
    async query(peer: PublishedPeer, message: string, signal: AbortSignal, taskId?: string) {
      const data = await request(AbortSignal.any([signal, AbortSignal.timeout(125_000)]), { botId: peer.botId, message, taskId });
      const result = agentResult.parse(data);
      if (result.trace?.length) index.record(result.trace, taskId);
      return result;
    },
  };
}
