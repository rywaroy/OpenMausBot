import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { appointment, overlaps, planAction, type Agenda, type CalendarEntry, type Contact, type Plan, type PlanAction, type Plans } from "../shared/personal-plans.ts";
import { writeFileAtomic } from "./atomic.ts";
import type { CompanyLink } from "./company-link.ts";
import { PASS, type RouteHandler } from "./routes/pass.ts";

const directory = z.array(z.object({ name: z.string().trim().min(1), email: z.string().email().toLowerCase() }));
const ownerAction = z.discriminatedUnion("kind", [
  ...planAction.options,
  z.object({ kind: z.literal("block"), title: z.string().trim().min(1).max(120), slot: appointment }),
  z.object({ kind: z.literal("remove"), id: z.string() }),
  z.object({ kind: z.literal("discard") }),
]);
const draftSchema = z.object({
  to: z.string().max(320), title: z.string().trim().min(1).max(120),
  start: z.string().datetime({ offset: true }), minutes: z.number().int().min(5).max(1440),
  place: z.string().trim().max(160).default(""),
});
const refuse = (error: string): never => { throw Object.assign(new Error(error), { status: 409 }); };

function changePlan(board: Plans, action: PlanAction): Plan {
  const me = board.self.id;
  const check = (slot: Plan["slots"][number], ignore?: string) => {
    if (slot.start <= Date.now()) refuse("Choose a future time.");
    if (board.items.some(p => p.id !== ignore && p.booked && overlaps(p.booked, slot))) refuse("Your calendar is busy at that time.");
  };
  if (action.kind === "invite" || action.kind === "message") {
    if (!board.people.some(p => p.id === action.to)) refuse("Choose a contact from the directory.");
    const meeting = action.kind === "invite";
    if (meeting) for (const slot of action.slots) check(slot);
    const item: Plan = {
      id: randomUUID(), from: me, to: action.to,
      title: meeting ? action.title : action.text.slice(0, 60),
      state: meeting ? "invited" : "chat", next: action.to,
      slots: meeting ? action.slots : [],
      history: [{ by: me, at: Date.now(), kind: action.kind, ...(meeting ? {} : { text: action.text }) }],
    };
    board.items.unshift(item);
    return item;
  }
  const item = board.items.find(p => p.id === action.id) ?? refuse("Conversation unavailable.");
  if (action.revision !== item.history.length) refuse("This conversation has changed. Open the latest proposal.");
  if (item.state === "cancelled" || item.state === "declined") refuse("This invitation has ended.");
  const other = me === item.from ? item.to : item.from;
  const entry: Plan["history"][number] = { by: me, at: Date.now(), kind: action.kind };
  if (action.kind === "reply") {
    entry.text = action.text;
    if (item.state === "chat") item.next = other;
  } else {
    if (item.state === "chat") refuse("This is a conversation.");
    if (action.kind === "cancel") {
      item.state = "cancelled";
      delete item.booked;
      delete item.next;
    } else {
      if (item.next !== me && !(action.kind === "offer" && item.state === "confirmed")) refuse("Waiting for the other person.");
      if (action.kind === "offer") {
        check(action.slot, item.id);
        item.slots = [action.slot];
        entry.slot = action.slot;
        item.state = "proposed";
        item.next = other;
      } else if (action.kind === "confirm") {
        if (item.state !== "proposed") refuse("Choose a time first.");
        const slot = item.slots[0]!;
        check(slot, item.id);
        item.state = "confirmed";
        item.booked = slot;
        entry.slot = slot;
        delete item.next;
      } else {
        item.state = item.booked ? "confirmed" : "declined";
        if (item.booked) item.slots = [item.booked];
        delete item.next;
      }
    }
  }
  item.history.push(entry);
  return item;
}

export function createPersonalPlans(deps: {
  dataDir: string;
  local: () => Contact[];
  single: () => boolean;
  personal: (id: string) => boolean;
  company?: CompanyLink;
}) {
  const { dataDir, company } = deps;
  const directoryPath = join(dataDir, "company-people.json");
  const drafts = new Map<string, Agenda["draft"]>();
  const entries = (bot: string): CalendarEntry[] => {
    const file = join(dataDir, "calendar-" + bot + ".json");
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  };
  function board(who: string, remote: boolean, action?: PlanAction): Plans {
    const contacts: Contact[] = remote
      ? directory.parse(JSON.parse(readFileSync(directoryPath, "utf8"))).map(p => ({ id: p.email, name: p.name }))
      : deps.local();
    const self = contacts.find(c => c.id === who) ?? refuse("This account is outside the directory.");
    const file = join(dataDir, remote ? "company-conversations.json" : "personal-conversations.json");
    const all: Plan[] = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
    const result = { self, people: contacts.filter(c => c.id !== who), items: all.filter(p => p.from === who || p.to === who) };
    if (action) {
      const changed = changePlan(result, action);
      if (changed.booked && action.kind === "confirm") {
        const other = changed.from === who ? changed.to : changed.from;
        if (all.some(p => p.id !== changed.id && (p.to === other || p.from === other) && p.booked && overlaps(p.booked, changed.booked!)) ||
          (!remote && entries(other).some(slot => overlaps(slot, changed.booked!)))) refuse("The other person is busy. Propose another time.");
      }
      writeFileAtomic(file, JSON.stringify([changed, ...all.filter(p => p.id !== changed.id)]), { mode: 0o600 });
    }
    return result;
  }
  const remoteFor = (bot: string) => deps.personal(bot) && company?.people;
  async function read(bot: string) {
    const remote = remoteFor(bot);
    return remote ? remote() : board(bot, false);
  }
  async function prepare(bot: string, raw: unknown) {
    const { people, items } = await read(bot);
    if (!raw) return { people, now: new Date().toString(), source: remoteFor(bot) ? "company" : "local agents" };
    const draft = draftSchema.safeParse(raw);
    if (!draft.success) refuse("Supply a contact id, subject, ISO time with timezone, and duration in minutes.");
    const { to, start, minutes, place, title } = draft.data!;
    if (!people.some(p => p.id === to)) refuse("Use the exact contact id from the directory.");
    const slot = { start: Date.parse(start), minutes, place };
    if (slot.start <= Date.now()) refuse("Choose a future time.");
    drafts.set(bot, { to, title, slot });
    return { prepared: true, sent: false, busy: entries(bot).some(e => overlaps(slot, e)) || items.some(p => p.booked && overlaps(p.booked, slot)) };
  }
  const route: RouteHandler = async ({ method, path, url, req, res, auth, json, readBody }) => {
    if (path === "/api/company/people" && existsSync(directoryPath)) {
      if (auth.kind !== "session" || !auth.session.email || auth.session.companyLink !== "people") return json(res, 403, { error: "Sign in for personal collaboration." });
      if (method === "GET") return json(res, 200, board(auth.session.email, true));
      const parsed = planAction.safeParse(await readBody(req, 32_768));
      if (!parsed.success) return json(res, 400, { error: "Invalid invitation or message." });
      return json(res, 200, board(auth.session.email, true, parsed.data));
    }
    const match = /^\/api\/bots\/([\w-]+)\/personal-plans$/.exec(path);
    if (!match) return PASS;
    if (method !== "GET" && method !== "POST") return json(res, 405, { error: "Use GET or POST." });
    const bot = match[1]!;
    if (!deps.single() || !auth.scopes.includes("admin") || !deps.local().some(p => p.id === bot)) return json(res, 403, { error: "Owner only." });
    const remote = remoteFor(bot);
    if (method === "GET" && url.searchParams.has("directory") && company && deps.personal(bot)) {
      const [services, contacts] = await Promise.all([company.list(), company.people?.()]);
      return json(res, 200, {
        services, people: contacts?.people ?? [],
        pending: contacts?.items.filter(item => item.next === contacts.self.id).length ?? 0,
      });
    }
    if (method === "GET" && url.searchParams.has("summary")) {
      const { self, items } = await read(bot);
      const pending = items.filter(item => item.next === self.id).length;
      return json(res, 200, { pending, draft: drafts.has(bot) });
    }
    if (method === "GET" && url.searchParams.has("services")) {
      return json(res, 200, company && deps.personal(bot) ? await company.list() : []);
    }
    const privateEntries = entries(bot);
    let result: Plans;
    if (method === "POST") {
      const parsed = ownerAction.safeParse(await readBody(req, 32_768));
      if (!parsed.success) return json(res, 400, { error: "Check the date, duration, contact and message." });
      const action = parsed.data;
      if (action.kind === "discard" || action.kind === "block" || action.kind === "remove") {
        const edit = action;
        result = await read(bot);
        if (edit.kind === "discard") drafts.delete(bot);
        else {
          if (edit.kind === "block") {
            if (result.items.some(p => (p.booked && overlaps(edit.slot, p.booked)) || (p.state === "proposed" && p.next !== result.self.id && overlaps(edit.slot, p.slots[0]!)))) refuse("An appointment already holds that time.");
            privateEntries.push({ ...edit.slot, id: randomUUID(), title: edit.title });
          } else {
            const index = privateEntries.findIndex(entry => entry.id === edit.id);
            if (index >= 0) privateEntries.splice(index, 1);
          }
          writeFileAtomic(join(dataDir, "calendar-" + bot + ".json"), JSON.stringify(privateEntries), { mode: 0o600 });
        }
      } else {
        const slots = action.kind === "invite" ? action.slots : action.kind === "offer" ? [action.slot] :
          action.kind === "confirm" ? (await read(bot)).items.find(item => item.id === action.id)?.slots ?? [] : [];
        if (slots.some(s => privateEntries.some(e => overlaps(s, e)))) refuse("Your calendar is busy at that time.");
        result = remote ? await remote(action) : board(bot, false, action);
        if (action.kind === "invite") drafts.delete(bot);
      }
    } else result = await read(bot);
    return json(res, 200, { ...result, privateEntries, draft: drafts.get(bot), remote: !!remote, company: !!company && deps.personal(bot) } satisfies Agenda);
  };
  return { route, prepare };
}
