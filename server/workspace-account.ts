import { createHash } from "node:crypto";
import { passwordRequest } from "./directory-password.ts";
import { mkdirSync, copyFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "./atomic.ts";
import { companyOrigin, connectWorkspace, type WorkspaceLink } from "./workspace-link.ts";
import type { workspaceLogin } from "./workspace-login.ts";
import { PASS, type RouteHandler } from "./routes/pass.ts";

const account = z.object({ origin: companyOrigin, email: z.string().trim().email().toLowerCase() });
export function collaborationDir(dir: string, link?: { origin: string; email?: string }) {
  if (!process.env.OMB_LOCAL_DESKTOP || !link?.email) return dir;
  const path = join(dir, "collaboration", createHash("sha256").update(link.origin + "/" + link.email).digest("hex"));
  if (!existsSync(path)) {
    mkdirSync(path, { recursive: true });
    const binding = join(dir, "company-account.json");
    if (existsSync(binding)) {
      const previous = account.parse(JSON.parse(readFileSync(binding, "utf8")));
      if (previous.origin === link.origin && previous.email === link.email) {
        for (const name of ["published-agents.json", "personal-capabilities.json", "peer-threads.json"]) {
          if (existsSync(join(dir, name))) copyFileSync(join(dir, name), join(path, name));
        }
      }
    }
  }
  return path;
}

const action = z.discriminatedUnion("action", [
  passwordRequest.extend({ action: z.literal("password") }),
  account.extend({ action: z.literal("start") }),
  account.extend({ action: z.literal("verify"), code: z.string().regex(/^\d{8}$/) }),
  z.object({ action: z.literal("logout") }),
]);

export function workspaceAccount(dir: string, current: () => WorkspaceLink | undefined, change: (link?: WorkspaceLink) => void, managed?: ReturnType<typeof workspaceLogin>) {
  const file = join(dir, "company-link.json");
  const binding = join(dir, "company-account.json");
  let bound = existsSync(binding) ? account.parse(JSON.parse(readFileSync(binding, "utf8"))) : undefined;
  let busy = false;
  const save = (path: string, value: unknown) => writeFileAtomic(path, JSON.stringify(value), { mode: 0o600 });
  function disconnect() {
    rmSync(file, { force: true });
    change();
  }
  if (bound) collaborationDir(dir, bound);
  const initial = current();
  if (bound && initial) initial.expired = disconnect;
  if (managed && ((initial && !bound) || (bound && (bound.origin !== managed.origin || bound.email !== managed.profile.email)))) {
    throw Error("Login configuration does not match the workspace binding.");
  }
  async function joinDirectory(cookie: string, origin: string, email: string) {
    const config = { origin, email, people: true, cookie };
    const next = connectWorkspace(config, dir);
    try {
      if ((await next.members()).self !== email) throw Error("Invalid workspace member");
      await next.sync();
      if (!managed) {
        collaborationDir(dir, { origin, email });
        save(binding, { origin, email });
      }
      bound = { origin, email };
      save(file, config);
      next.expired = disconnect;
      change(next);
    } finally {
      if (current() !== next) next.close();
    }
  }
  const status = () => {
    const link = current();
    return {
      ...(process.env.OMB_LOCAL_DESKTOP && { local: true, directory: process.env.OMB_DIRECTORY_ORIGIN }),
      managed: managed?.profile.username, mode: process.env.OMB_WORKSPACE_CLIENT,
      origin: link?.origin ?? bound?.origin, email: bound?.email, connected: !!link, online: link?.online ?? false,
    };
  };
  const route: RouteHandler = async ({ req, res, path, method, auth, readBody, json }) => {
    if (path !== "/api/workspace/account") return PASS;
    if (!auth.scopes.includes("admin") || (auth.kind !== "session" && auth.kind !== "loopback")) return json(res, 403, { error: "Owner access required." });
    if (method === "GET") return json(res, 200, status());
    if (managed) return json(res, 409, { error: "bound" });
    if (method !== "POST" || !req.headers["content-type"]?.startsWith("application/json")) return json(res, 400, { error: "Send JSON." });
    const parsed = action.safeParse(await readBody(req, 4096));
    if (!parsed.success) return json(res, 400, { error: "invalid" });
    if (busy) return json(res, 409, { error: "busy" });
    busy = true;
    try {
      const input = parsed.data;
      const link = current();
      if (input.action === "logout") {
        if (!link) return json(res, 200, status());
        if (!bound) {
          bound = account.parse({ origin: link.origin, email: (await link.members()).self });
          save(binding, bound);
        }
        const revoked = await link.logout();
        if (current()) disconnect();
        return json(res, 200, { ...status(), revoked });
      }
      if (input.action === "password") {
        if (!process.env.OMB_LOCAL_DESKTOP || link) return json(res, 409, { error: "bound" });
        const origin = companyOrigin.parse(process.env.OMB_DIRECTORY_ORIGIN);
        const response = await fetch(origin + "/api/auth/password", {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify({ username: input.username, password: input.password, join: true }),
        });
        if (!response.ok) return json(res, response.status, { error: response.status === 401 ? "wrongPassword" : response.status === 429 ? "wait" : "server" });
        const { email } = account.pick({ email: true }).parse(await response.json());
        await joinDirectory(response.headers.getSetCookie()[0]!.split(";")[0]!, origin, email);
        return json(res, 200, status());
      }
      const { email, origin } = input;
      if (link || (bound && (origin !== bound.origin || email !== bound.email))) return json(res, 409, { error: "bound" });
      const response = await fetch(origin + "/api/auth/email/" + input.action, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(30000), headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(input.action === "start" ? { email } : { email, code: input.code, companyLink: true, people: true, label: "OpenMausBot Desktop" }),
      });
      if (!response.ok) {
        if (response.status === 403) return json(res, 400, { error: "member" });
        if (response.status === 429) return json(res, 429, { error: "wait" });
        if (response.status === 401 || response.status === 400) return json(res, 400, { error: "code" });
        return json(res, 502, { error: "server" });
      }
      if (input.action === "start") return json(res, 200, { sent: true });
      const result = z.object({ companyLink: z.literal(true), session: z.object({ email: z.literal(email) }) }).safeParse(await response.json());
      if (!result.success) return json(res, 502, { error: "server" });
      await joinDirectory(response.headers.getSetCookie()[0]!.split(";")[0]!, origin, email);
      return json(res, 200, status());
    } catch (error) {
      console.warn("Workspace sign-in failed", error instanceof Error ? error.name : "unknown");
      return json(res, 502, { error: "server" });
    } finally {
      busy = false;
    }
  };
  return { route, joinDirectory };
}
