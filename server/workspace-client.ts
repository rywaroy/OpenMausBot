import { fork, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as probe, type AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "./atomic.ts";
import { passwordRequest } from "./directory-password.ts";
import { json, readBody } from "./harness/http.ts";
import { isProxied, parseCookies, serializeSessionCookie } from "./request-auth.ts";
import { serveStatic } from "./static-files.ts";
import { companyOrigin } from "./workspace-link.ts";
import { workspaceIdentity, type WorkspaceClaim, type WorkspaceTicket } from "./workspace-login.ts";

process.umask(0o077);
const origin = companyOrigin.parse(process.env.OMB_DIRECTORY_ORIGIN);
const root = resolve(process.env.OMB_WORKSPACES_DIR || join(homedir(), ".openmausbot-workspaces"));
const staticDir = resolve(process.env.OMB_STATIC_DIR || "dist");
const port = Number(process.env.OMB_PORT || 28610);
const host = "127.0.0.1:" + port;
const browserCookie = "omb_client_" + port;
const member = z.object({ email: workspaceIdentity.shape.email, name: z.string() });
const keyFor = (email: string) => createHash("sha256").update(origin + "/" + email).digest("hex");
type Worker = { child: ChildProcess; port: number; cookieName: string };
const directories = new Map<string, string>();
const workers = new Map<string, Promise<Worker>>();
const children = new Set<ChildProcess>();

mkdirSync(root, { recursive: true });
for (const entry of readdirSync(root, { withFileTypes: true })) {
  const dir = join(root, entry.name);
  const file = join(dir, "company-account.json");
  if (!entry.isDirectory() || !existsSync(file)) continue;
  const identity = workspaceIdentity.parse(JSON.parse(readFileSync(file, "utf8")));
  if (identity.origin !== origin) continue;
  const key = keyFor(identity.email);
  if (directories.has(key)) throw Error("Duplicate local workspace binding: " + dir);
  directories.set(key, dir);
}

async function localPort() {
  const server = probe().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  return port;
}

async function reply(child: ChildProcess) {
  const abort = new AbortController();
  child.once("exit", failed);
  function failed() { abort.abort(); }
  try {
    const [result] = await once(child, "message", { signal: abort.signal });
    if (!result) throw Error("Workspace sign-in failed.");
    return result;
  } finally {
    child.off("exit", failed);
  }
}

async function boot(key: string, dir: string): Promise<Worker> {
  const [app, webhook] = await Promise.all([localPort(), localPort()]);
  const child = fork(new URL("./index.ts", import.meta.url), [], {
    env: { ...process.env, HOME: dir, OMB_DATA_DIR: dir, OMB_PORT: String(app), OMB_WEBHOOK_PORT: String(webhook),
      OMB_LAN: "0", OMB_DEV_TRUST_LOCAL_BROWSER: "0", OMB_WORKSPACE_CLIENT: "1",
      XDG_CONFIG_HOME: join(dir, ".config"), XDG_CACHE_HOME: join(dir, ".cache"), XDG_DATA_HOME: join(dir, ".local/share") },
  });
  children.add(child);
  child.once("exit", () => {
    children.delete(child);
    workers.delete(key);
  });
  const { cookieName } = await reply(child);
  return { child, cookieName, port: app };
}

function worker(key: string, dir: string) {
  if (!workers.has(key)) workers.set(key, boot(key, dir));
  return workers.get(key)!;
}

let signingIn = false;
async function login(req: IncomingMessage, res: ServerResponse) {
  if (req.headers.origin !== "http://" + host || !req.headers["content-type"]?.startsWith("application/json")) {
    return json(res, 403, { error: "origin" });
  }
  const input = passwordRequest.safeParse(await readBody(req, 4096));
  if (!input.success) return json(res, 400, { error: "invalid" });
  if (signingIn) return json(res, 409, { error: "busy" });
  signingIn = true;
  try {
    const { username } = input.data;
    const linked = (dir?: string) => !!dir && existsSync(join(dir, "company-link.json"));
    const authenticate = (join: boolean) => fetch(origin + "/api/auth/password", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ ...input.data, join }),
    });
    // A username can change owners. Only the directory can select the bound email.
    const needsLink = ![...directories.values()].some(linked);
    const response = await authenticate(needsLink);
    if (response.status === 429) return json(res, 429, { error: "wait" });
    if (response.status === 401) return json(res, 401, { error: "credentials" });
    if (!response.ok) return json(res, 502, { error: "server" });
    const { email, name } = member.parse(await response.json());
    const key = keyFor(email);
    let dir = directories.get(key);
    let cookie: string | undefined;
    if (!linked(dir)) {
      const grant = needsLink ? response : await authenticate(true);
      if (!needsLink && (!grant.ok || member.parse(await grant.json()).email !== email)) throw Error("Workspace grant failed.");
      cookie = grant.headers.getSetCookie()[0]!.split(";")[0]!;
    }
    if (!dir) {
      dir = mkdtempSync(join(root, "personal-"));
      const config = process.env.OMB_WORKSPACE_CONFIG;
      if (config) copyFileSync(config, join(dir, "config.json"));
      writeFileAtomic(join(dir, "company-account.json"), JSON.stringify({ origin, email }), { mode: 0o600 });
      directories.set(key, dir);
    }
    const { child } = await worker(key, dir);
    child.send({ email, name, username, cookie } satisfies WorkspaceClaim);
    const ticket: WorkspaceTicket = await reply(child);
    res.setHeader("set-cookie", serializeSessionCookie(browserCookie, key + "." + ticket.token,
      { secure: false, maxAgeSeconds: ticket.maxAgeSeconds }));
    json(res, 200, { ok: true });
  } finally {
    signingIn = false;
  }
}

async function upstream(req: IncomingMessage) {
  const value = parseCookies(req.headers.cookie).get(browserCookie);
  if (!value) return;
  const [key, token] = value.split(".");
  const dir = directories.get(key);
  if (!dir || !token) return;
  const target = await worker(key, dir);
  const headers = { ...req.headers, cookie: target.cookieName + "=" + token };
  return { target, key, options: { host: "127.0.0.1", port: target.port, path: req.url, method: req.method, headers } };
}

const server = createServer(async (req, res) => {
  if (req.headers.host !== host || isProxied(req)) return json(res, 403, { error: "origin" });
  try {
    const path = new URL(req.url!, "http://" + host).pathname;
    if (req.method === "POST" && path === "/api/workspace/login") return await login(req, res);
    if (req.method === "GET" && !path.startsWith("/api/") && serveStatic(res, path, staticDir, req)) return;
    const route = await upstream(req);
    if (!route) return json(res, 401, { error: "Sign in required.", code: "workspace_login" });
    const proxy = request(route.options, response => {
      const cookies = response.headers["set-cookie"];
      if (cookies) {
        const prefix = route.target.cookieName + "=";
        response.headers["set-cookie"] = cookies.filter(c => c.startsWith(prefix))
          .map(c => browserCookie + "=" + route.key + "." + c.slice(prefix.length));
      }
      res.writeHead(response.statusCode!, response.headers);
      response.pipe(res);
      res.on("close", () => response.destroy());
    });
    proxy.on("error", () => res.destroy());
    req.pipe(proxy);
  } catch (error) {
    console.warn("Client request failed", error instanceof Error ? error.name : "unknown");
    json(res, 502, { error: "server" });
  }
});

server.on("upgrade", async (req, socket, head) => {
  if (req.headers.host !== host || isProxied(req)) return socket.destroy();
  const route = await upstream(req).catch(() => undefined);
  if (!route) return socket.destroy();
  const proxy = request(route.options);
  proxy.on("upgrade", (response, remote, rest) => {
    const lines = ["HTTP/1.1 101 Switching Protocols"];
    for (const [name, value] of Object.entries(response.headers)) {
      if (name !== "set-cookie") lines.push(name + ": " + value);
    }
    socket.write(lines.join("\r\n") + "\r\n\r\n");
    socket.write(rest);
    remote.write(head);
    remote.on("error", () => socket.destroy());
    socket.on("error", () => remote.destroy());
    socket.pipe(remote).pipe(socket);
  });
  proxy.on("response", response => { response.destroy(); socket.destroy(); });
  proxy.on("error", () => socket.destroy());
  proxy.end();
});

server.listen(port, "127.0.0.1", () => {
  console.log("OpenMausBot client http://" + host);
  for (const [key, dir] of directories) {
    if (existsSync(join(dir, "company-link.json"))) void worker(key, dir).catch(() => console.warn("Failed to resume workspace", dir));
  }
});
function stop() {
  server.close();
  server.closeAllConnections();
  for (const child of children) child.kill();
}
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
