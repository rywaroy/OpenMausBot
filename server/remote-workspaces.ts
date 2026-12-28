import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { z } from "zod";
import { json, readBody } from "./harness/http.ts";
import { companyOrigin } from "./workspace-link.ts";
import { parseCookies, serializeSessionCookie } from "./request-auth.ts";

export const managedPlace = z.object({ email: z.string().email(), name: z.string(), url: companyOrigin });
const linkSchema = z.object({ origin: companyOrigin, cookie: z.string(), email: z.string().email() });

export function remoteWorkspaces(dir: string, cookieName: string) {
  const file = join(dir, "company-link.json");
  function link() {
    if (existsSync(file)) return linkSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  }
  let active: { id: string; owner: string; place: z.infer<typeof managedPlace>; cookie: string } | undefined;
  function selection(req: IncomingMessage) {
    return parseCookies(req.headers.cookie).get(cookieName);
  }
  function current(req: IncomingMessage) {
    if (active && active.id === selection(req) && active.owner === link()?.cookie) return active;
  }
  function leave(res: ServerResponse) {
    res.setHeader("set-cookie", serializeSessionCookie(cookieName, "", { secure: false, maxAgeSeconds: 0 }));
    const previous = active;
    active = undefined;
    if (previous) void fetch(previous.place.url + "/api/auth/logout", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { origin: previous.place.url, cookie: previous.cookie },
    }).catch(() => console.warn("Remote workspace was offline at sign out."));
  }
  async function admin(req: IncomingMessage, res: ServerResponse) {
    const account = link();
    if (!account || selection(req)) return json(res, 403, { error: "forbidden" });
    const response = await fetch(account.origin + "/api/company/admin", {
      method: req.method, redirect: "error", signal: AbortSignal.timeout(10000),
      headers: { origin: account.origin, cookie: account.cookie, "content-type": "application/json" },
      body: req.method === "POST" ? JSON.stringify(await readBody(req, 65536)) : undefined,
    });
    res.setHeader("Cache-Control", "no-store");
    return json(res, response.status, await response.json());
  }
  async function places(req: IncomingMessage, res: ServerResponse) {
    const account = link();
    const selected = current(req)?.place;
    const input = req.method === "POST" ? z.object({ target: z.string().email().nullable() }).parse(await readBody(req, 4096)) : undefined;
    if (input?.target === null) {
      leave(res);
      return json(res, 200, { ok: true });
    }
    if (!account) return input ? json(res, 401, { error: "account" }) : json(res, 200, { entries: [] });
    const response = await fetch(account.origin + "/api/company/management", {
      method: input ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { origin: account.origin, cookie: account.cookie, "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) return json(res, response.status, { error: "management" });
    if (!input) {
      const { entries, admin } = z.object({ entries: managedPlace.array(), admin: z.boolean().optional() }).parse(await response.json());
      return json(res, 200, { entries, selected, email: account.email, admin });
    }
    const { ticket, ...place } = managedPlace.extend({ ticket: z.string().uuid() }).parse(await response.json());
    const claim = await fetch(place.url + "/api/workspace/claim", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
      headers: { origin: place.url, "content-type": "application/json" },
      body: JSON.stringify({ ticket, target: place.email }),
    });
    if (!claim.ok) return json(res, claim.status, { error: "claim" });
    if (active) leave(res);
    const id = randomUUID();
    active = { id, owner: account.cookie, place, cookie: claim.headers.getSetCookie()[0]!.split(";")[0]! };
    res.setHeader("set-cookie", serializeSessionCookie(cookieName, id, { secure: false, maxAgeSeconds: 86400 }));
    json(res, 200, { ok: true });
  }
  return { places, admin, current, selection, leave };
}
