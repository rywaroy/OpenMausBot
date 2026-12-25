import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Plans, PlanAction } from "../shared/personal-plans.ts";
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
  if (existsSync(file)) return connectCompany(JSON.parse(readFileSync(file, "utf8")));
}

export function connectCompany(config: unknown) {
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
  return {
    people: people ? async (action?: PlanAction) => await request(AbortSignal.timeout(8000), action, "people") as Plans : undefined,
    get: (id: string) => peers.get(id),
    async list() {
      const { agents } = directory.parse(await request(AbortSignal.timeout(5000)));
      peers.clear();
      return agents.map(({ id: botId, name, capabilities }) => {
        const id = "company-" + botId;
        peers.set(id, { company: true, id, botId, name });
        return { id, name, capabilities };
      });
    },
    async query(peer: CompanyPeer, message: string, signal: AbortSignal) {
      const data = await request(AbortSignal.any([signal, AbortSignal.timeout(125_000)]), { botId: peer.botId, message });
      return answer.parse(data).reply;
    },
  };
}
