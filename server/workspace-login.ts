import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { companyOrigin } from "./workspace-link.ts";
import { loginName, passwordRequest } from "./directory-password.ts";
import { json, readBody } from "./harness/http.ts";
import { isProxied, serializeSessionCookie } from "./request-auth.ts";
import { cookieMaxAgeSeconds, type SessionRegistry } from "./sessions.ts";

const deployment = z.object({
  origin: companyOrigin,
  workspaces: z.array(z.object({
    port: z.number().int().positive().max(65535), email: z.string().email().toLowerCase(), username: loginName,
  })).min(1),
});

export function workspaceLogin(file: string, port: number, sessions: SessionRegistry, cookieName: string) {
  const { origin, workspaces } = deployment.parse(JSON.parse(readFileSync(file, "utf8")));
  const self = workspaces.find(row => row.port === port);
  if (!self || (["port", "username", "email"] as const).some(key => new Set(workspaces.map(row => row[key])).size !== workspaces.length)) {
    throw Error("Each local workspace requires a unique port, email and username.");
  }
  const email = self.email;
  const userId = "workspace:" + origin + "/" + email;
  const profile = { username: self.username, email };
  const local = (number: number) => "http://127.0.0.1:" + number;
  let busy = false;

  async function login(req: IncomingMessage, res: ServerResponse, connected: boolean,
    join: (response: Response, origin: string, email: string) => Promise<void>) {
    if (req.headers.origin !== local(port) || req.headers.host !== "127.0.0.1:" + port || isProxied(req) ||
      !req.headers["content-type"]?.startsWith("application/json")) return json(res, 403, { error: "origin" });
    const input = passwordRequest.safeParse(await readBody(req, 4096));
    if (!input.success) return json(res, 400, { error: "invalid" });
    const target = workspaces.find(row => row.username === input.data.username);
    if (!target) return json(res, 401, { error: "credentials" });
    if (busy) return json(res, 409, { error: "busy" });
    busy = true;
    try {
      const forward = target.port !== port;
      const host = forward ? local(target.port) : origin;
      const response = await fetch(host + (forward ? "/api/workspace/login" : "/api/auth/password"), {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
        headers: { origin: host, "content-type": "application/json" },
        body: JSON.stringify(forward ? input.data : { ...input.data, join: !connected }),
      });
      if (response.status === 429) return json(res, 429, { error: "wait" });
      if (response.status === 401) return json(res, 401, { error: "credentials" });
      if (!response.ok) return json(res, 502, { error: "server" });
      if (forward) {
        res.setHeader("set-cookie", response.headers.getSetCookie());
      } else {
        const member = z.object({ email: z.literal(email), name: z.string() }).parse(await response.json());
        if (!connected) await join(response, origin, email);
        const issued = sessions.issue({ label: member.name, userId, scopes: ["admin", "client"], cookieOnly: true });
        res.setHeader("set-cookie", serializeSessionCookie(cookieName, issued.token, {
          secure: false, maxAgeSeconds: cookieMaxAgeSeconds(issued.session),
        }));
      }
      return json(res, 200, { port: target.port });
    } catch (error) {
      console.warn("Workspace login failed", error instanceof Error ? error.name : "unknown");
      return json(res, 502, { error: "server" });
    } finally {
      busy = false;
    }
  }
  return { login, origin, profile, userId };
}
