import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { member } from "../shared/company-directory.ts";
import type { EnterpriseState } from "../shared/enterprise.ts";
import { writeFileAtomic } from "./atomic.ts";
import { loginName, makePassword, passwordRecord } from "./directory-password.ts";
import { companyOrigin } from "./workspace-link.ts";

const email = z.string().trim().email().toLowerCase();
const name = z.string().trim().min(1).max(80);
const management = z.object({
  url: companyOrigin, admins: email.array(), keyHash: z.string().length(64), key: z.string().optional(),
  generation: z.string().optional(), description: z.string().default(""), running: z.boolean().default(true),
  archived: z.boolean().default(false),
});
const rosterSchema = member.extend({
  email, name, employeeId: z.string().trim().min(1).optional(), department: z.string().trim().min(1).optional(),
  login: passwordRecord.optional(), management: management.optional(), admin: z.boolean().default(false), disabled: z.boolean().default(false),
}).array().min(1);
const person = z.object({ email, name, department: z.string().trim().max(80), admin: z.boolean() });
const place = z.object({ email, name, description: z.string().trim().max(300), official: z.boolean(), admins: email.array().min(1) });
const mutation = z.discriminatedUnion("action", [
  person.extend({ action: z.literal("addMember"), username: loginName }),
  person.extend({ action: z.literal("editMember") }),
  z.object({ action: z.literal("resetPassword"), email }),
  z.object({ action: z.literal("disable"), email, disabled: z.boolean() }),
  place.extend({ action: z.literal("addWorkspace"), running: z.boolean() }),
  place.extend({ action: z.literal("editWorkspace") }),
  z.object({ action: z.literal("run"), email, running: z.boolean() }),
  z.object({ action: z.literal("archive"), email, archived: z.boolean() }),
]);

export function enterpriseDirectory(dir: string) {
  const people = join(dir, "company-people.json");
  const file = join(dir, "enterprise.json");
  const control = process.env.OMB_CONTROL_DIR;
  const enabled = !!control && !!process.env.OMB_ENTERPRISE_ADMINS;
  const url = enabled ? companyOrigin.parse(process.env.OMB_SERVICE_PUBLIC_URL) : undefined;
  const bootstrap = process.env.OMB_DIRECTORY_SEED ?? people;
  const fresh = !enabled || !existsSync(file);
  let roster = rosterSchema.parse(JSON.parse(readFileSync(fresh ? bootstrap : file, "utf8")));
  if (new Set(roster.map(m => m.email)).size !== roster.length) throw Error("Duplicate directory member.");
  if (enabled && fresh) {
    for (const address of process.env.OMB_ENTERPRISE_ADMINS!.split(",")) {
      const row = roster.find(m => m.email === email.parse(address) && !m.management && !m.disabled);
      if (!row) throw Error("Unknown initial enterprise administrator.");
      row.admin = true;
    }
    for (const { management: service } of roster) {
      if (!service) continue;
      service.key = randomBytes(32).toString("base64url");
      service.keyHash = createHash("sha256").update(service.key).digest("hex");
      service.generation = randomUUID();
      service.url = url!;
    }
  }
  const active = (m: typeof roster[number]) => !m.disabled && (!m.management || (m.management.running && !m.management.archived));
  const current = (address: string) => roster.find(m => m.email === address && active(m));
  const canAdmin = (address: string) => enabled && !!current(address)?.admin;
  const login = (username: string) => roster.find(m => m.login?.username === username && active(m));
  const members = () => roster.filter(m => active(m) && (!enabled || !m.management)).map(m => m.email);
  const managedBy = (address: string) => roster.flatMap(m => active(m) && m.management?.admins.includes(address)
    ? [{ email: m.email, name: m.name, url: m.management.url }] : []);
  const logins = roster.flatMap(m => m.login ? [m.login.username] : []);
  if (new Set(logins).size !== logins.length) throw Error("Duplicate workspace username.");
  if (!process.env.OMB_SIGNIN_SMTP_URL?.trim() && !logins.length) throw Error("Configure directory accounts or SMTP.");

  function persist(next: typeof roster) {
    const save = (path: string, data: unknown) => writeFileAtomic(path, JSON.stringify(data), { mode: 0o600 });
    if (enabled) save(file, next);
    roster = next;
    if (enabled || bootstrap !== people) save(people, roster.filter(active).map(({ name, email, department, employeeId, official }) =>
      ({ name, email, department, employeeId, official })));
    if (enabled) save(join(control!, "workspaces.json"), roster.flatMap(m => {
      if (!m.management || !active(m)) return [];
      const { key, generation } = m.management;
      return [{ email: m.email, key, generation }];
    }));
  }
  persist(roster);

  function state(self: string, online: (email: string) => boolean): EnterpriseState {
    return {
      self,
      members: roster.flatMap(m => m.management ? [] : [{
        email: m.email, name: m.name, department: m.department, username: m.login?.username, admin: m.admin, disabled: m.disabled,
      }]),
      workspaces: roster.flatMap(m => m.management ? [{
        email: m.email, name: m.name, description: m.management.description, official: !!m.official,
        admins: m.management.admins, running: m.management.running, archived: m.management.archived,
        online: active(m) && online(m.email),
      }] : []),
    };
  }
  let writing = false;
  async function change(self: string, body: unknown, revoke: (address: string) => void) {
    const input = mutation.parse(body);
    if (!canAdmin(self)) return { error: "forbidden" };
    if (writing) return { error: "busy" };
    writing = true;
    try {
      const next = structuredClone(roster);
      const row = next.find(m => m.email === input.email);
      const adding = input.action === "addMember" || input.action === "addWorkspace";
      if (adding && row) return { error: "duplicate" };
      if (!adding && !row) return { error: "missing" };
      let password: string | undefined;
      let disconnect = false;
      if (input.action === "addWorkspace" || input.action === "editWorkspace") {
        if (row && (!row.management || row.management.archived)) return { error: "missing" };
        if (input.admins.some(a => !next.some(m => m.email === a && !m.disabled && !m.management))) return { error: "admins" };
        const key = row?.management?.key ?? randomBytes(32).toString("base64url");
        const service = {
          key, url: url!, keyHash: createHash("sha256").update(key).digest("hex"), admins: [...new Set(input.admins)],
          description: input.description, generation: randomUUID(), archived: false,
          running: input.action === "addWorkspace" ? input.running : row!.management!.running,
        };
        const fields = { name: input.name, official: input.official, management: service };
        if (row) Object.assign(row, fields);
        else next.push({ ...fields, email: input.email, admin: false, disabled: false });
      } else if (input.action === "run" || input.action === "archive") {
        const service = row?.management;
        if (!service) return { error: "missing" };
        if (input.action === "archive") {
          if (service.running) return { error: "stopFirst" };
          service.archived = input.archived;
        } else {
          if (service.archived) return { error: "missing" };
          service.running = input.running;
        }
        service.generation = randomUUID();
        disconnect = !service.running;
      } else {
        if (row?.management) return { error: "missing" };
        if (input.action === "addMember") {
          if (next.some(m => m.login?.username === input.username)) return { error: "duplicate" };
          password = randomBytes(15).toString("base64url");
          next.push({ email: input.email, name: input.name, admin: input.admin, disabled: false,
            department: input.department || undefined, login: await makePassword(input.username, password) });
        } else if (input.action === "editMember") {
          if (self === input.email && !input.admin) return { error: "self" };
          Object.assign(row!, { name: input.name, department: input.department || undefined, admin: input.admin });
        } else {
          if (input.email === self) return { error: "self" };
          if (input.action === "disable") {
            row!.disabled = input.disabled;
            disconnect = input.disabled;
          } else {
            if (!row?.login) return { error: "missing" };
            password = randomBytes(15).toString("base64url");
            row.login = await makePassword(row.login.username, password);
            disconnect = true;
          }
          for (const m of next) {
            if (m.management?.admins.includes(input.email)) m.management.generation = randomUUID();
          }
        }
      }
      persist(next);
      if (disconnect) revoke(input.email);
      return { password };
    } finally {
      writing = false;
    }
  }
  return { current, members, managedBy, login, canAdmin, state, change };
}
