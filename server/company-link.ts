import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { localIndex } from "./directory-sync.ts";
import { searchLocal } from "./company-directory.ts";
import type { DirectoryQuery } from "../shared/company-directory.ts";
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
const answer = z.object({ reply: z.string().min(1) });

export interface CompanyPeer {
  company: true;
  id: string;
  name: string;
  botId: string;
}

export type CompanyLink = ReturnType<typeof connectCompany>;

export function loadCompanyLink(dataDir: string) {
  const file = join(dataDir, "company-link.json");
  if (existsSync(file)) return connectCompany(JSON.parse(readFileSync(file, "utf8")), dataDir);
}

export function connectCompany(config: unknown, dataDir?: string) {
  const { origin, cookie, people } = credentials.parse(config);
  const peers = new Map<string, CompanyPeer>();
  async function request(signal: AbortSignal, body?: object, path = "agents") {
    const response = await fetch(origin + "/api/company/" + path, {
      method: body ? "POST" : "GET", redirect: "error", signal,
      headers: { origin, cookie, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`Company agent request failed (HTTP ${response.status}).`);
    return response.json();
  }
  const index = localIndex(dataDir, { origin, cookie }, (version, keys) =>
    request(AbortSignal.timeout(30000), keys && { keys }, "agents?index=" + version));
  function savedAgents() {
    return [...index.rows.values()].flatMap(({ entry }) =>
      entry.kind === "company" && entry.target && index.saved.has(entry.target)
        ? [{ id: entry.target, name: entry.name, description: entry.capabilities.join(" · "), online: entry.online, company: true }]
        : []);
  }
  const exchange = people ? async (action?: PeerAction) => await request(AbortSignal.timeout(8000), action, "exchanges?active") as Mailbox : undefined;
  const members = () => request(AbortSignal.timeout(5000), undefined, "exchanges?directory") as Promise<Mailbox>;
  return {
    exchange, members,
    people: people ? async () => await request(AbortSignal.timeout(8000), undefined, "people") as { items: { booked?: Appointment }[] } : undefined,
    savedAgents,
    get(id: string): CompanyPeer | undefined {
      const saved = savedAgents().find(agent => agent.id === "remote-" + id);
      return saved ? { company: true, id, botId: id.slice("company-".length), name: saved.name } : peers.get(id);
    },
    sync: index.refresh,
    async pin(target: string, saved: boolean) {
      if (!index.ready) await index.refresh();
      if (![...index.rows.values()].some(({ entry }) => entry.kind === "company" && entry.target === target)) return false;
      index.pin(target, saved);
      return true;
    },
    async search(input: DirectoryQuery, refresh = false) {
      if (!index.ready || refresh) await index.refresh();
      const page = await searchLocal(index, input);
      for (const row of page.entries) {
        if (row.kind !== "company" || !row.target) continue;
        const id = row.target.slice("remote-".length);
        peers.set(id, { company: true, id, botId: id.slice("company-".length), name: row.name });
      }
      return page;
    },
    async list() {
      const [raw, contacts] = await Promise.all([request(AbortSignal.timeout(5000)), people ? members() : undefined]);
      const { agents } = directory.parse(raw);
      const services = agents.map(({ id: botId, name, capabilities }) => {
        const id = "company-" + botId;
        peers.set(id, { company: true, id, botId, name });
        return { id, name, capabilities };
      });
      const colleagues = (contacts?.people ?? []).flatMap(({ id, name, capabilities, direct }) => {
        const target = "person-" + Buffer.from(id).toString("base64url");
        return [
          ...(capabilities.length ? [{ id: target, name, capabilities }] : []),
          ...(direct ?? []).map(g => ({ id: target + "." + g.id, name, capabilities: [g.description] })),
        ];
      });
      return [...services, ...colleagues];
    },
    async query(peer: CompanyPeer, message: string, signal: AbortSignal) {
      const data = await request(AbortSignal.any([signal, AbortSignal.timeout(125_000)]), { botId: peer.botId, message });
      return answer.parse(data).reply;
    },
  };
}
