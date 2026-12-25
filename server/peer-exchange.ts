import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "./atomic.ts";
import { PASS, type RouteHandler } from "./routes/pass.ts";

const id = z.string().uuid();
const text = z.string().trim().min(1).max(2000);
const mode = z.enum(["read", "match", "propose"]);
export const invocation = z.object({ target: z.string().startsWith("remote-person-"), request: text, mode: mode.or(z.literal("invoke")).transform(value => value === "invoke" ? "read" as const : value) });
const option = z.object({ key: text, label: text });
const offer = z.object({ tool: text, args: z.record(z.string(), z.unknown()), options: z.array(option).min(1).max(64) });
const source = z.string().regex(/^[a-f0-9]{24}$/);
const task = z.object({ id, capability: source.optional(), to: z.string().email(), mode, request: text, offer: offer.optional() });
const action = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("publish"), grants: z.array(z.object({ readers: z.array(z.string().email()), description: text, id: source.optional(), direct: z.boolean().optional(), audience: z.enum(["department", "company", "people"]).optional(), departments: z.array(z.string()).optional() })) }),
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
  expires: number;
  selected?: Option;
  approvals: string[];
  state: "pending" | "held" | "review" | "done" | "declined";
  result?: string;
};
export interface Mailbox {
  people: { id: string; name: string; department?: string; capabilities: string[]; direct?: { id: string; description: string }[] }[];
  self: string;
  items: Exchange[];
}

export function peerExchangeRoute(dir: string): RouteHandler {
  const file = join(dir, "company-decisions.json");
  const roster = join(dir, "company-people.json");
  const directory = z.array(z.object({ name: text, email: z.string().email().toLowerCase(), department: z.string().trim().min(1).optional() }));
  const grants = new Map<string, Extract<PeerAction, {kind: "publish"}>["grants"]>();
  const tasks: Exchange[] = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  return async ({ path, method, url, req, auth, readBody, res, json }) => {
    if (path !== "/api/company/exchanges" || !existsSync(roster)) return PASS;
    const email = auth.kind === "session" && auth.session.companyLink === "people" && auth.session.email;
    const members = directory.parse(JSON.parse(readFileSync(roster, "utf8")));
    const member = members.find(m => m.email === email);
    if (!email || !member) return json(res, 403, { error: "Directory membership required." });
    const people = members.filter(m => m.email !== email).map(m => {
      const allowed = (grants.get(m.email) ?? []).filter(g => g.audience === "company" ||
        (g.audience === "department" ? member.department && g.departments?.includes(member.department) : g.readers.includes(email)));
      return { id: m.email, name: m.name, department: m.department,
        capabilities: allowed.filter(g => !g.direct).map(g => g.description),
        direct: allowed.flatMap(g => g.direct && g.id ? [{ id: g.id, description: g.description }] : []),
      };
    });
    if (method === "GET" && url.searchParams.has("directory")) return json(res, 200, { self: email, people, items: [] });
    const input = method === "POST" ? action.safeParse(await readBody(req, 65536)) : undefined;
    if (input && !input.success) return json(res, 400, { error: "Invalid capability request." });
    const a = input?.data;
    for (let i = tasks.length - 1; i >= 0; i--) {
      if (tasks[i]!.expires < Date.now() && !tasks[i]!.selected) tasks.splice(i, 1);
    }
    const involved = (x: Exchange) => x.from === email || x.to === email;
    if (a?.kind === "publish") grants.set(email, a.grants);
    else if (a?.kind === "invoke") {
      const recipient = people.find(p => p.id === a.to);
      const available = a.capability ? recipient?.direct.some(g => g.id === a.capability) : recipient?.capabilities.length;
      if (!available || (a.capability && a.offer) || tasks.some(x => x.id === a.id) || (a.mode !== "read") !== !!a.offer)
        return json(res, 403, { error: "Capability unavailable." });
      tasks.push({ ...a, from: email, state: "pending", expires: Date.now() + 60000, approvals: [] });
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
    return json(res, 200, { self: email, people, items: tasks.filter(involved) } satisfies Mailbox);
  };
}
