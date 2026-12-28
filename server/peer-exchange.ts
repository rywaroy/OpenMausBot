import { callingAgent, type CallIdentity } from "./call-identity.ts";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { DirectoryEntry } from "../shared/company-directory.ts";
import { writeFileAtomic } from "./atomic.ts";
import { PASS, type RouteHandler } from "./routes/pass.ts";

const id = z.string().uuid();
const text = z.string().trim().min(1).max(2000);
const mode = z.enum(["read", "match", "propose"]);
export const invocation = z.object({
  target: z.string().min(1),
  request: text,
  mode: mode.or(z.literal("invoke")).default("invoke").transform(value => value === "invoke" ? "read" as const : value),
});
const option = z.object({ key: text, label: text });
const offer = z.object({ tool: text, args: z.record(z.string(), z.unknown()), options: z.array(option).min(1).max(64) });
const source = z.string().regex(/^[a-f0-9]{24}$/);
const task = z.object({ id, caller: callingAgent.optional(), agent: source.optional(), capability: source.optional(), to: z.string().email(), mode, request: text, offer: offer.optional() });
const action = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("publish"), grants: z.array(z.object({ readers: z.array(z.string().email()), description: text, agent: source.optional(), agentName: text.optional(), id: source.optional(), direct: z.boolean().optional(), audience: z.enum(["department", "company", "people"]).optional(), departments: z.array(z.string()).optional() })) }),
  task.extend({ kind: z.literal("invoke") }),
  z.object({ kind: z.literal("hold"), id }),
  z.object({ kind: z.literal("result"), id, result: z.string().max(16000) }),
  z.object({ kind: z.literal("select"), id, key: text }),
  z.object({ kind: z.literal("approve"), id }),
  z.object({ kind: z.literal("decline"), id }),
]);
export type PeerAction = z.infer<typeof action>;
export type Option = z.infer<typeof option>;
export type Exchange = z.infer<typeof task> & {
  from: string;
  fromName?: string;
  fromEmployeeId?: string;
  fromDepartment?: string;
  expires: number;
  selected?: Option;
  approvals: string[];
  state: "pending" | "held" | "review" | "done" | "declined";
  result?: string;
};
export interface Mailbox {
  people: { id: string; name: string; department?: string; capabilities: string[]; direct?: { id: string; description: string }[] }[];
  self: string;
  profile?: CallIdentity["user"];
  items: Exchange[];
}

export function createPeerExchange(dir: string) {
  const file = join(dir, "company-decisions.json");
  const roster = join(dir, "company-people.json");
  const directory = z.array(z.object({ name: text, email: z.string().email().toLowerCase(), employeeId: text.optional(), department: z.string().trim().min(1).optional() }));
  const grants = new Map<string, Extract<PeerAction, {kind: "publish"}>["grants"]>();
  const lastSeen = new Map<string, number>();
  const online = (email: string) => Date.now() - (lastSeen.get(email) ?? 0) < 30_000;
  const tasks: Exchange[] = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  const readMembers = () => directory.parse(JSON.parse(readFileSync(roster, "utf8")));
  type Member = z.infer<typeof directory>[number];
  function visible(member: Member, owner: string) {
    return (grants.get(owner) ?? []).filter(g => g.audience === "company" ||
      (g.audience === "department" ? member.department && g.departments?.includes(member.department) : g.readers.includes(member.email)));
  }

  function entries(email: string): DirectoryEntry[] {
    if (!existsSync(roster)) return [];
    const members = readMembers();
    const member = members.find(m => m.email === email);
    if (!member) return [];
    const rows: DirectoryEntry[] = [];
    for (const { email: id, name, department } of members) {
      const owner = { email: id, name, department };
      if (owner.email === email) continue;
      const base = "remote-person-" + Buffer.from(owner.email).toString("base64url");
      const agents = new Map<string, DirectoryEntry>();
      const capabilities: string[] = [];
      for (const g of visible(member, owner.email)) {
        const target = g.direct ? base + "." + g.id : g.agent ? base + ".agent-" + g.agent : base;
        const entry: DirectoryEntry = agents.get(target) ?? { kind: "agent", name: g.agentName ?? g.description, owner, online: online(owner.email), target, capabilities: [] };
        entry.capabilities.push(g.description);
        agents.set(target, entry);
        if (!g.direct) capabilities.push(g.description);
      }
      rows.push({ kind: "person", name: owner.name, owner, online: online(owner.email), target: capabilities.length ? base : undefined, capabilities });
      rows.push(...agents.values());
    }
    return rows;
  }

  const route: RouteHandler = async ({ path, method, url, req, auth, readBody, res, json }) => {
    if (path !== "/api/company/exchanges" || !existsSync(roster)) return PASS;
    const email = auth.kind === "session" && auth.session.companyLink === "people" && auth.session.email;
    const members = readMembers();
    const member = members.find(m => m.email === email);
    if (!email || !member) return json(res, 403, { error: "Directory membership required." });
    if (method === "POST" && url.searchParams.has("offline")) {
      lastSeen.delete(email);
      return json(res, 200, { ok: true });
    }
    const contact = (m: Member) => {
      const allowed = visible(member, m.email);
      return { id: m.email, name: m.name, department: m.department,
        capabilities: allowed.filter(g => !g.direct).map(g => g.description),
        direct: allowed.flatMap(g => g.direct && g.id ? [{ id: g.id, description: g.description }] : []),
      };
    };
    const contacts = members.filter(m => m.email !== email);
    if (method === "GET" && url.searchParams.has("directory")) return json(res, 200, { self: email, profile: member, people: contacts.map(contact), items: [] });
    const input = method === "POST" ? action.safeParse(await readBody(req, 65536)) : undefined;
    if (input && !input.success) return json(res, 400, { error: "Invalid capability request." });
    const a = input?.data;
    for (let i = tasks.length - 1; i >= 0; i--) {
      if (tasks[i]!.expires < Date.now() && !tasks[i]!.selected) tasks.splice(i, 1);
    }
    const involved = (x: Exchange) => x.from === email || x.to === email;
    if (a?.kind === "publish") {
      grants.set(email, a.grants);
      lastSeen.set(email, Date.now());
    } else if (a?.kind === "invoke") {
      if (!online(a.to)) return json(res, 403, { error: "Capability unavailable." });
      const available = contacts.some(m => m.email === a.to) && visible(member, a.to).some(g =>
        a.capability ? g.direct && g.id === a.capability : !g.direct && (!a.agent || g.agent === a.agent));
      if (!available || (a.capability && a.offer) || tasks.some(x => x.id === a.id) || (a.mode !== "read") !== !!a.offer)
        return json(res, 403, { error: "Capability unavailable." });
      tasks.push({ ...a, from: email, fromName: member.name, fromDepartment: member.department, fromEmployeeId: member.employeeId, state: "pending", expires: Date.now() + 60000, approvals: [] });
    } else if (a) {
      const x = tasks.find(item => item.id === a.id && involved(item));
      if (!x) return json(res, 404, { error: "Unknown request." });
      const receiving = x.to === email && x.state === "pending";
      if (receiving && a.kind === "hold" && x.mode === "read") {
        x.state = "held";
        x.expires = Date.now() + 86400000;
      } else if (receiving && a.kind === "select" && x.mode === "propose" && x.offer) {
        const selected = x.offer.options.find(o => o.key === a.key);
        if (!selected) return json(res, 400, { error: "Unknown option." });
        x.selected = selected;
        x.state = "review";
      } else if ((receiving || (x.state === "held" && x.to === email)) && a.kind === "result") {
        x.result = a.result;
        x.state = "done";
      } else if (a.kind === "approve" && x.state === "review" && !x.approvals.includes(email)) {
        x.approvals.push(email);
        if (x.approvals.length === 2) x.state = "done";
      } else if (a.kind === "decline" && x.state === "review") x.state = "declined";
      else return json(res, 409, { error: "Decision no longer available." });
      if (x.selected) writeFileAtomic(file, JSON.stringify(tasks.filter(t => t.selected)), { mode: 0o600 });
    }
    const items = tasks.filter(involved);
    const peers = new Set(items.map(x => x.from === email ? x.to : x.from));
    const people = contacts.filter(m => !url.searchParams.has("active") || peers.has(m.email)).map(contact);
    return json(res, 200, { self: email, people, items } satisfies Mailbox);
  };
  return { route, entries, online, disconnect(email: string) {
    lastSeen.delete(email);
    grants.delete(email);
  } };
}
