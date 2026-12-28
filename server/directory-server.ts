import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { member } from "../shared/company-directory.ts";
import { agentDirectory } from "./routes/agent-directory.ts";
import { createPeerExchange } from "./peer-exchange.ts";
import { companyOrigin } from "./workspace-link.ts";
import { SessionRegistry, cookieMaxAgeSeconds } from "./sessions.ts";
import { correctPassword, passwordRecord, passwordRequest } from "./directory-password.ts";
import { parseCookies, requestSource, serializeSessionCookie, sessionCookieName } from "./request-auth.ts";
import { loadEnvironmentId } from "./environment.ts";
import { createEmailSignIn } from "./account-signin.ts";
import { emailSignInRoute, EMAIL_START_PATH, EMAIL_VERIFY_PATH } from "./routes/email-sign-in.ts";
import { dispatchRoutes } from "./routes/pass.ts";
import { json, readBody } from "./harness/http.ts";

process.umask(0o077);
const dataDir = process.env.OMB_DATA_DIR ?? "/data";
const port = Number(process.env.OMB_PORT ?? 8799);
const origin = companyOrigin.parse(process.env.OMB_PUBLIC_URL);
const emailEnabled = Boolean(process.env.OMB_SIGNIN_SMTP_URL?.trim());
mkdirSync(dataDir, { recursive: true });
const roster = member.extend({
  login: passwordRecord.optional(),
  management: z.object({ url: companyOrigin, admins: z.array(z.string().email().toLowerCase()), keyHash: z.string().length(64) }).optional(),
  email: z.string().email().toLowerCase(), name: z.string().trim().min(1),
  employeeId: z.string().trim().min(1).optional(), department: z.string().trim().min(1).optional(),
}).array().min(1).parse(JSON.parse(readFileSync(join(dataDir, "company-people.json"), "utf8")));
const logins = new Map<string, typeof roster[number]>();
for (const member of roster) {
  if (!member.login) continue;
  if (logins.has(member.login.username)) throw Error("Duplicate workspace username.");
  logins.set(member.login.username, member);
}
if (!emailEnabled && !logins.size) throw Error("Configure directory accounts or SMTP.");
const members = roster.map(m => m.email);
if (new Set(members).size !== members.length) throw Error("Duplicate directory member.");
const sessions = new SessionRegistry({
  file: join(dataDir, "sessions.json"), emailScopes: email => members.includes(email) ? ["client"] : null,
});
sessions.revalidateEmailSessions();
const tickets = new Map<string, { target: string; actor: string; session: string }>();
const managedBy = (actor: string) => roster.flatMap(row => row.management?.admins.includes(actor)
  ? [{ email: row.email, name: row.name, url: row.management.url }] : []);
const cookieName = sessionCookieName(port, loadEnvironmentId(dataDir));
const signIn = emailEnabled ? {
  emailSignIn: createEmailSignIn({ allow: { admins: [], members } }), sessions, cookieName,
  cloudHome: false, environment: () => ({}), target: () => new URL(origin).host, extensionOrigins: () => new Set<string>(),
} : undefined;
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
    if (method === "POST" && path === "/api/auth/service") {
      const { email, key } = z.object({ email: z.string().email(), key: z.string() }).parse(await readBody(req, 4096));
      const user = roster.find(row => row.email === email);
      if (!user?.management || createHash("sha256").update(key).digest("hex") !== user.management.keyHash) {
        return json(res, 403, { error: "service" });
      }
      const issued = sessions.issue({ email, companyLink: "people", label: "Service", scopes: ["client"] });
      res.setHeader("Set-Cookie", serializeSessionCookie(cookieName, issued.token, {
        secure: origin.startsWith("https:"), maxAgeSeconds: cookieMaxAgeSeconds(issued.session),
      }));
      return json(res, 200, { email, name: user.name });
    }
    if (method === "POST" && path === "/api/auth/password") {
      const parsed = passwordRequest.extend({ join: z.boolean() }).safeParse(await readBody(req, 4096));
      if (!parsed.success) return json(res, 400, { error: "invalid" });
      const input = parsed.data;
      const source = requestSource(req);
      if (!sessions.attemptAllowed(source).ok) return json(res, 429, { error: "wait" });
      const user = logins.get(input.username);
      if (!await correctPassword(input.password, user?.login) || !user) {
        sessions.noteFailure(source);
        return json(res, 401, { error: "credentials" });
      }
      sessions.clearFailures(source);
      if (input.join) {
        const issued = sessions.issue({ email: user.email, companyLink: "people", label: "Workspace", scopes: ["client"] });
        res.setHeader("Set-Cookie", serializeSessionCookie(cookieName, issued.token, {
          secure: origin.startsWith("https:"), maxAgeSeconds: cookieMaxAgeSeconds(issued.session),
        }));
      }
      return json(res, 200, { email: user.email, name: user.name, managed: managedBy(user.email) });
    }
    if (signIn && (path === EMAIL_START_PATH || path === EMAIL_VERIFY_PATH)) {
      if (await emailSignInRoute(signIn, req, res, path, method)) return;
    }
    const cookie = parseCookies(req.headers.cookie).get(cookieName);
    const session = sessions.authenticate(cookie, "company");
    if (!session?.companyLink || !session.email || !members.includes(session.email)) return json(res, 401, { error: "Sign in required." });
    if (path === "/api/company/management") {
      const entries = managedBy(session.email);
      if (method === "GET") return json(res, 200, { entries });
      if (method !== "POST") return json(res, 405, { error: "method" });
      const body = z.union([z.object({ ticket: z.string().uuid() }), z.object({ target: z.string().email() })]).parse(await readBody(req, 4096));
      if ("ticket" in body) {
        const grant = tickets.get(body.ticket);
        if (!grant || grant.target !== session.email || !sessions.isLive(grant.session)) return json(res, 403, { error: "grant" });
        tickets.delete(body.ticket);
        return json(res, 200, { actor: grant.actor });
      }
      const entry = entries.find(row => row.email === body.target);
      if (!entry) return json(res, 403, { error: "manager" });
      const ticket = randomUUID();
      tickets.set(ticket, { target: entry.email, actor: session.email, session: session.id });
      setTimeout(() => tickets.delete(ticket), 30000).unref();
      return json(res, 200, { ...entry, ticket });
    }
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
