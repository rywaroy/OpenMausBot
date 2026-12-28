import { createServer } from "node:http";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { member } from "../shared/company-directory.ts";
import { agentDirectory } from "./routes/agent-directory.ts";
import { createPeerExchange } from "./peer-exchange.ts";
import { companyOrigin } from "./workspace-link.ts";
import { SessionRegistry } from "./sessions.ts";
import { parseCookies, sessionCookieName } from "./request-auth.ts";
import { loadEnvironmentId } from "./environment.ts";
import { createEmailSignIn } from "./account-signin.ts";
import { emailSignInRoute, EMAIL_START_PATH, EMAIL_VERIFY_PATH } from "./routes/email-sign-in.ts";
import { dispatchRoutes } from "./routes/pass.ts";
import { json, readBody } from "./harness/http.ts";

process.umask(0o077);
const dataDir = process.env.OMB_DATA_DIR ?? "/data";
const port = Number(process.env.OMB_PORT ?? 8799);
const origin = companyOrigin.parse(process.env.OMB_PUBLIC_URL);
if (!process.env.OMB_SIGNIN_SMTP_URL?.trim()) throw Error("Set OMB_SIGNIN_SMTP_URL for email verification.");
mkdirSync(dataDir, { recursive: true });
const roster = member.extend({
  email: z.string().email().toLowerCase(), name: z.string().trim().min(1),
  employeeId: z.string().trim().min(1).optional(), department: z.string().trim().min(1).optional(),
}).array().min(1).parse(JSON.parse(readFileSync(join(dataDir, "company-people.json"), "utf8")));
const members = roster.map(m => m.email);
if (new Set(members).size !== members.length) throw Error("Duplicate directory member.");
const sessions = new SessionRegistry({
  file: join(dataDir, "sessions.json"), emailScopes: email => members.includes(email) ? ["client"] : null,
});
sessions.revalidateEmailSessions();
const cookieName = sessionCookieName(port, loadEnvironmentId(dataDir));
const signIn = {
  emailSignIn: createEmailSignIn({ allow: { admins: [], members } }), sessions, cookieName,
  cloudHome: false, environment: () => ({}), target: () => new URL(origin).host, extensionOrigins: () => new Set<string>(),
};
const peers = createPeerExchange(dataDir);
const directory = agentDirectory({
  dataDir, people: peers.entries, live: id => sessions.isLive(id),
  revoke(id, email) { sessions.revoke(id); peers.disconnect(email); },
});
const routes = [directory.route, peers.route];
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url!, origin);
    const path = url.pathname;
    const method = req.method!;
    if (path === "/api/health" && method === "GET") return json(res, 200, { service: "openmausbot-directory" });
    if (req.headers.origin !== origin) return json(res, 403, { error: "Invalid directory origin." });
    if (path === EMAIL_START_PATH || path === EMAIL_VERIFY_PATH) {
      if (await emailSignInRoute(signIn, req, res, path, method)) return;
    }
    const cookie = parseCookies(req.headers.cookie).get(cookieName);
    const session = sessions.authenticate(cookie, "company");
    if (!session?.companyLink || !session.email || !members.includes(session.email)) return json(res, 401, { error: "Sign in required." });
    const handled = await dispatchRoutes(routes, { req, res, url, path, method, json, readBody,
      auth: { kind: "session", session, via: "cookie", scopes: session.scopes } });
    if (!handled) json(res, 404, { error: "Unknown directory route." });
  } catch (error) {
    if (res.headersSent) return res.end();
    console.warn("Directory request failed", error instanceof Error ? error.name : "unknown");
    json(res, 400, { error: "Directory request failed." });
  }
});
server.listen(port, process.env.OMB_BIND_ADDRESS ?? "127.0.0.1", () => console.log("OpenMausBot directory", origin));
process.once("SIGTERM", () => {
  sessions.close();
  server.close();
  server.closeAllConnections();
});
