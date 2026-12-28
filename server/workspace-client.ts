import { request as secureRequest } from "node:https";
import { managedPlace, remoteWorkspaces } from "./remote-workspaces.ts";
import { fork, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as probe, type AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { hostedWorkspace } from "../shared/enterprise.ts";
import { writeFileAtomic } from "./atomic.ts";
import { passwordRequest } from "./directory-password.ts";
import { json, readBody } from "./harness/http.ts";
import { fromOwnPage, isProxied, parseCookies, serializeSessionCookie } from "./request-auth.ts";
import { serveStatic } from "./static-files.ts";
import { companyOrigin, directoryEndpoint } from "./workspace-link.ts";
import { workspaceIdentity, type WorkspaceClaim, type WorkspaceTicket } from "./workspace-login.ts";

process.umask(0o077);
const mode = z.enum(["desktop", "shared", "service", "lab"]).parse(process.env.OMB_WORKSPACE_MODE ?? "desktop");
const local = mode === "desktop";
const origin = local && !process.env.OMB_DIRECTORY_ORIGIN ? "" : companyOrigin.parse(process.env.OMB_DIRECTORY_ORIGIN);
const root = resolve(process.env.OMB_WORKSPACES_DIR || join(homedir(), ".openmausbot-workspaces"));
const staticDir = resolve(process.env.OMB_STATIC_DIR || "dist");
const port = Number(process.env.OMB_PORT || 28610);
const base = mode === "service" && process.env.OMB_SERVICE_PUBLIC_URL
  ? companyOrigin.parse(process.env.OMB_SERVICE_PUBLIC_URL) : "http://127.0.0.1:" + port;
const host = new URL(base).host;
const control = mode === "service" && process.env.OMB_CONTROL_DIR ? join(process.env.OMB_CONTROL_DIR, "workspaces.json") : undefined;
const generations = new Map<string, string>();
const openRequests = new Map<{ destroy(): unknown }, string>();
const keys = mode === "service" && !control && process.env.OMB_SERVICE_KEYS
  ? z.record(z.string().email(), z.string().min(32)).parse(JSON.parse(readFileSync(process.env.OMB_SERVICE_KEYS, "utf8"))) : {};
const serviceAccounts = control ? new Set<string>() : mode === "service"
  ? new Set(workspaceIdentity.shape.email.array().min(1).parse(process.env.OMB_SERVICE_ACCOUNTS?.split(",").map(s => s.trim()) ?? Object.keys(keys)))
  : undefined;
const browserCookie = "omb_client_" + mode + "_" + port;
const desktopFile = join(root, ".shared-" + port);
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
let desktopSession = mode === "shared" && existsSync(desktopFile) ? readFileSync(desktopFile, "utf8") : undefined;
const member = z.object({ email: workspaceIdentity.shape.email, name: z.string(), managed: managedPlace.array().default([]) });
const keyFor = (email: string) => digest(origin + "/" + email);
type Worker = { ownerToken?: string; child: ChildProcess; port: number; cookieName: string };
const directories = new Map<string, string>();
const workers = new Map<string, Promise<Worker>>();
const children = new Set<ChildProcess>();

mkdirSync(root, { recursive: true });
if (!local) for (const entry of readdirSync(root, { withFileTypes: true })) {
  const dir = join(root, entry.name);
  const file = join(dir, "company-account.json");
  if (!entry.isDirectory() || !existsSync(file)) continue;
  const identity = workspaceIdentity.parse(JSON.parse(readFileSync(file, "utf8")));
  if (identity.origin !== origin || (!control && serviceAccounts && !serviceAccounts.has(identity.email))) continue;
  const key = keyFor(identity.email);
  if (directories.has(key)) throw Error("Duplicate local workspace binding: " + dir);
  directories.set(key, dir);
}

function ensureDir(email: string) {
  const key = keyFor(email);
  let dir = directories.get(key);
  if (!dir) {
    dir = mkdtempSync(join(root, "personal-"));
    if (process.env.OMB_WORKSPACE_CONFIG) copyFileSync(process.env.OMB_WORKSPACE_CONFIG, join(dir, "config.json"));
    writeFileAtomic(join(dir, "company-account.json"), JSON.stringify({ origin, email }), { mode: 0o600 });
    directories.set(key, dir);
  }
  return dir;
}

const localDir = resolve(process.env.OMB_LOCAL_WORKSPACE || join(root, "local"));
const remote = local ? remoteWorkspaces(localDir, browserCookie) : undefined;
if (local && !existsSync(localDir)) {
  mkdirSync(localDir, { recursive: true });
  if (process.env.OMB_WORKSPACE_CONFIG) copyFileSync(process.env.OMB_WORKSPACE_CONFIG, join(localDir, "config.json"));
}
async function provision(email: string, key: string) {
  const dir = ensureDir(email);
  const file = join(dir, "company-link.json");
  if (existsSync(file)) {
    const { cookie } = JSON.parse(readFileSync(file, "utf8"));
    const check = await fetch(directoryEndpoint(origin) + "/api/company/exchanges?directory", {
      headers: { origin, cookie }, redirect: "error", signal: AbortSignal.timeout(8000),
    });
    if (check.ok && z.object({ self: z.string() }).parse(await check.json()).self === email) return;
  }
  const response = await fetch(directoryEndpoint(origin) + "/api/auth/service", {
    method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ email, key }),
    redirect: "error", signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw Error("Service registration failed for " + email);
  const cookie = response.headers.getSetCookie()[0]!.split(";")[0]!;
  writeFileAtomic(file, JSON.stringify({ origin, email, people: true, cookie }), { mode: 0o600 });
}

for (const [email, key] of Object.entries(keys)) {
  if (serviceAccounts?.has(email)) await provision(email, key);
}

let synchronizing: Promise<void> | undefined;
function synchronize() {
  if (!control) return;
  synchronizing ??= applyConfiguration(control).finally(() => { synchronizing = undefined; });
  return synchronizing;
}

async function applyConfiguration(file: string) {
  const desired = hostedWorkspace.array().parse(JSON.parse(readFileSync(file, "utf8")));
  for (const email of serviceAccounts!) {
    const key = keyFor(email);
    const next = desired.find(row => row.email === email);
    const connected = existsSync(join(directories.get(key)!, "company-link.json"));
    if (next && connected && next.generation === generations.get(key)) continue;
    generations.delete(key);
    for (const [connection, workspace] of openRequests) if (workspace === key) connection.destroy();
    if (next && connected) continue;
    serviceAccounts!.delete(email);
    const ready = workers.get(key);
    if (ready) {
      const { child } = await ready;
      const stopped = once(child, "exit");
      child.kill("SIGTERM");
      await stopped;
    }
  }
  for (const row of desired) {
    const key = keyFor(row.email);
    if (!workers.has(key)) {
      try {
        await provision(row.email, row.key);
        if (!server.listening) return;
        await worker(key, ensureDir(row.email));
      } catch (error) {
        console.warn("Could not start workspace", row.email, error instanceof Error ? error.name : "unknown");
        continue;
      }
    }
    serviceAccounts!.add(row.email);
    generations.set(key, row.generation);
  }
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
  const child = fork(new URL(import.meta.url.endsWith(".ts") ? "./index.ts" : "./index.js", import.meta.url), [], {
    env: { ...process.env, HOME: dir, OMB_DATA_DIR: dir, OMB_PORT: String(app), OMB_WEBHOOK_PORT: String(webhook),
      OMB_LAN: "0", OMB_DEV_TRUST_LOCAL_BROWSER: "0", OMB_WORKSPACE_CLIENT: local ? "" : mode,
      OMB_LOCAL_DESKTOP: local ? "1" : "", OMB_BIND_ADDRESS: "127.0.0.1", OMB_SERVICE_KEYS: undefined,
      XDG_CONFIG_HOME: join(dir, ".config"), XDG_CACHE_HOME: join(dir, ".cache"), XDG_DATA_HOME: join(dir, ".local/share") },
  });
  children.add(child);
  child.once("exit", () => {
    children.delete(child);
    workers.delete(key);
  });
  const { cookieName, ownerToken } = await reply(child);
  if (mode === "service" && !control) child.once("exit", () => {
    if (server.listening) void worker(key, dir).catch(() => console.warn("Failed to restart service workspace", dir));
  });
  return { child, cookieName, ownerToken, port: app };
}

function worker(key: string, dir: string) {
  if (!workers.has(key)) workers.set(key, boot(key, dir));
  return workers.get(key)!;
}

let releasing: Promise<unknown> | undefined;
function releaseDesktop(child: ChildProcess) {
  desktopSession = undefined;
  rmSync(desktopFile, { force: true });
  releasing = once(child, "exit").finally(() => { releasing = undefined; });
  child.kill("SIGTERM");
  return releasing;
}

let signingIn = false;
async function login(req: IncomingMessage, res: ServerResponse) {
  if (req.headers.origin !== base || !req.headers["content-type"]?.startsWith("application/json")) {
    return json(res, 403, { error: "origin" });
  }
  await synchronize();
  const claim = req.url === "/api/workspace/claim";
  const body = await readBody(req, 4096);
  const input = passwordRequest.extend({ target: z.string().email().optional() }).safeParse(body);
  if (claim && serviceAccounts) {
    const { target, ticket } = z.object({ ticket: z.string().uuid(), target: z.string().email() }).parse(body);
    const dir = directories.get(keyFor(target));
    if (!dir || !serviceAccounts.has(target)) return json(res, 403, { error: "target" });
    const { cookie } = JSON.parse(readFileSync(join(dir, "company-link.json"), "utf8"));
    const grant = await fetch(directoryEndpoint(origin) + "/api/company/management", {
      method: "POST", headers: { origin, cookie, "content-type": "application/json" },
      redirect: "error", signal: AbortSignal.timeout(8000), body: JSON.stringify({ ticket }),
    });
    if (!grant.ok) return json(res, 403, { error: "grant" });
    const { actor } = z.object({ actor: z.string().email() }).parse(await grant.json());
    return issue(res, { email: target, name: actor, username: target });
  }
  if (!input.success) return json(res, 400, { error: "invalid" });
  if (signingIn) return json(res, 409, { error: "busy" });
  signingIn = true;
  try {
    const { username } = input.data;
    const linked = (dir?: string) => !!dir && existsSync(join(dir, "company-link.json"));
    const authenticate = (join: boolean) => fetch(directoryEndpoint(origin) + "/api/auth/password", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ username, password: input.data.password, join }),
    });
    // A username can change owners. Only the directory can select the bound email.
    const needsLink = !serviceAccounts && ![...directories.values()].some(linked);
    const response = await authenticate(needsLink);
    if (response.status === 429) return json(res, 429, { error: "wait" });
    if (response.status === 401) return json(res, 401, { error: "credentials" });
    if (!response.ok) return json(res, 502, { error: "server" });
    const { email, name, managed } = member.parse(await response.json());
    if (serviceAccounts && !serviceAccounts.has(email)) {
      const choices = managed.filter(row => row.url === base && serviceAccounts.has(row.email) && directories.has(keyFor(row.email)));
      if (choices.length > 1 && !input.data.target) return json(res, 200, { choices });
      const chosen = input.data.target ? choices.find(row => row.email === input.data.target) : choices[0];
      if (!chosen) return json(res, 403, { error: "service_account" });
      return await issue(res, { email: chosen.email, name: email, username: chosen.email });
    }
    const key = keyFor(email);
    if (mode === "shared") {
      await releasing;
      for (const [previous, ready] of workers) {
        if (previous === key) continue;
        const { child } = await ready;
        child.send("busy");
        if ((await reply(child)).busy) return json(res, 409, { error: "workspace_busy" });
        await releaseDesktop(child);
      }
    }
    const dir = directories.get(key);
    let cookie: string | undefined;
    if (!linked(dir)) {
      const grant = needsLink ? response : await authenticate(true);
      if (!needsLink && (!grant.ok || member.parse(await grant.json()).email !== email)) throw Error("Workspace grant failed.");
      cookie = grant.headers.getSetCookie()[0]!.split(";")[0]!;
    }
    return await issue(res, { email, name, username, cookie });
  } finally {
    signingIn = false;
  }
}

const issuing = new Set<string>();
async function issue(res: ServerResponse, claim: WorkspaceClaim) {
  const key = keyFor(claim.email);
  const generation = generations.get(key);
  if (control && !generation) return json(res, 403, { error: "inactive" });
  if (issuing.has(key)) return json(res, 409, { error: "busy" });
  issuing.add(key);
  try {
    const { child } = await worker(key, ensureDir(claim.email));
    child.send(claim);
    const ticket: WorkspaceTicket = await reply(child).catch(async error => {
      if (mode === "shared" && child.exitCode === null && !child.signalCode) await releaseDesktop(child);
      throw error;
    });
    const value = key + "." + (generation ? generation + "." : "") + ticket.token;
    if (mode === "shared") {
      desktopSession = digest(value);
      writeFileAtomic(desktopFile, desktopSession, { mode: 0o600 });
    }
    res.setHeader("set-cookie", serializeSessionCookie(browserCookie, value,
      { secure: base.startsWith("https:"), maxAgeSeconds: ticket.maxAgeSeconds }));
    json(res, 200, { ok: true });
  } finally {
    issuing.delete(key);
  }
}

async function upstream(req: IncomingMessage) {
  if (remote) {
    const selected = remote.current(req);
    if (selected) {
      const url = new URL(selected.place.url);
      const headers: IncomingMessage["headers"] = { ...req.headers, cookie: selected.cookie, host: url.host, origin: url.origin };
      delete headers.authorization;
      delete headers["x-openmausbot-desktop-owner"];
      delete headers.referer;
      return { key: "remote", target: undefined, send: url.protocol === "https:" ? secureRequest : request,
        options: { host: url.hostname, port: url.port || undefined, path: req.url, method: req.method, headers } };
    }
    if (remote.selection(req)) return;
    const target = await worker("local", localDir);
    return { key: "local", target, send: request, options: { host: "127.0.0.1", port: target.port, path: req.url,
      method: req.method, headers: { ...req.headers, cookie: "", "x-openmausbot-desktop-owner": target.ownerToken } } };
  }
  const value = parseCookies(req.headers.cookie).get(browserCookie);
  if (!value) return;
  const [key, credential, managedToken] = value.split(".");
  if (control && (!generations.has(key) || credential !== generations.get(key))) return;
  const token = control ? managedToken : credential;
  if (mode === "shared" && (desktopSession !== digest(value) || (signingIn && !workers.has(key)))) return;
  const dir = directories.get(key);
  if (!dir || !token) return;
  const target = await worker(key, dir);
  const headers: IncomingMessage["headers"] = { ...req.headers, cookie: target.cookieName + "=" + token };
  if (mode === "service") headers["x-forwarded-proto"] = new URL(base).protocol.slice(0, -1);
  return { target, key, send: request, options: { host: "127.0.0.1", port: target.port, path: req.url, method: req.method, headers } };
}

function allowed(req: IncomingMessage) {
  return req.headers.host === host && (!req.headers.origin || req.headers.origin === base)
    && (mode === "service" || (!isProxied(req) && fromOwnPage(req)));
}

const server = createServer(async (req, res) => {
  if (!allowed(req)) return json(res, 403, { error: "origin" });
  try {
    const path = new URL(req.url!, "http://" + host).pathname;
    if (req.method === "GET" && path === "/api/workspace/mode") return json(res, 200, { mode, selected: remote?.current(req)?.place });
    if (remote && (path === "/api/workspace/places" || path === "/api/workspace/admin")) {
      if (req.method !== "GET" && (req.method !== "POST" || req.headers.origin !== base || !req.headers["content-type"]?.startsWith("application/json"))) {
        return json(res, 403, { error: "origin" });
      }
      return path === "/api/workspace/admin" ? await remote.admin(req, res) : await remote.places(req, res);
    }
    if (!local && req.method === "POST" && (path === "/api/workspace/login" || path === "/api/workspace/claim")) return await login(req, res);
    if (req.method === "GET" && !path.startsWith("/api/") && serveStatic(res, path, staticDir, req)) return;
    const route = await upstream(req);
    if (!route && remote) {
      remote.leave(res);
      return json(res, 401, { code: "workspace_offline", error: "Workspace changed. Reload." });
    }
    if (!route) return json(res, 401, { error: "Sign in required.", code: "workspace_login", workspaceMode: mode });
    if (control) {
      openRequests.set(res, route.key);
      res.once("close", () => openRequests.delete(res));
    }
    const unavailable = () => {
      if (remote && route.key === "remote" && path === "/api/auth/session") {
        remote.leave(res);
        return json(res, 401, { error: "Remote workspace offline", code: "workspace_offline" });
      }
      json(res, 502, { error: "server" });
    };
    const proxy = route.send(route.options, response => {
      if (remote && route.key === "remote" && path === "/api/auth/session" && response.statusCode === 401) {
        response.resume();
        return unavailable();
      }
      const cookies = response.headers["set-cookie"];
      if (remote) {
        delete response.headers["set-cookie"];
        if (route.key === "remote" && path === "/api/auth/logout") remote.leave(res);
      } else if (cookies) {
        const prefix = route.target!.cookieName + "=";
        const generation = control ? generations.get(route.key) + "." : "";
        response.headers["set-cookie"] = cookies.filter(c => c.startsWith(prefix))
          .map(c => browserCookie + "=" + route.key + "." + generation + c.slice(prefix.length));
      }
      if (mode === "shared" && path === "/api/auth/session" && response.statusCode === 401 && !releasing) {
        void releaseDesktop(route.target!.child);
      }
      if (mode === "shared" && req.method === "POST" && path === "/api/auth/logout" && response.statusCode === 200) {
        response.resume();
        const exit = releasing ?? releaseDesktop(route.target!.child);
        void exit.then(() => {
          res.setHeader("set-cookie", response.headers["set-cookie"]!);
          json(res, 200, { ok: true });
        });
        return;
      }
      res.writeHead(response.statusCode!, response.headers);
      response.pipe(res);
      res.on("close", () => response.destroy());
    });
    proxy.on("error", () => res.headersSent ? res.destroy() : unavailable());
    req.pipe(proxy);
  } catch (error) {
    console.warn("Client request failed", error instanceof Error ? error.name : "unknown");
    json(res, 502, { error: "server" });
  }
});

server.on("upgrade", async (req, socket, head) => {
  if (!allowed(req)) return socket.destroy();
  const route = await upstream(req).catch(() => undefined);
  if (!route) return socket.destroy();
  if (control) {
    openRequests.set(socket, route.key);
    socket.once("close", () => openRequests.delete(socket));
  }
  const proxy = route.send(route.options);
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

server.listen(port, mode === "service" ? process.env.OMB_BIND_ADDRESS ?? "127.0.0.1" : "127.0.0.1", () => {
  console.log("OpenMausBot client", base, mode);
  if (local) return void worker("local", localDir);
  if (mode === "shared") return;
  if (control) {
    const refresh = () => void synchronize()?.catch(error => console.warn("Workspace update failed:", error.message));
    refresh();
    setInterval(refresh, 1000).unref();
    return;
  }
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
