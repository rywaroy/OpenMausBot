import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { verificationServerEnvironment } from "../scripts/control-omb.ts";
import { makePassword } from "./directory-password.ts";
import { freePortBlock } from "./testing/ports.ts";
import { hostTimeout } from "./testing/host-timeout.ts";

it("provisions a verified member once and switches back to an existing workspace on the same client", async ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), "omb-account-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const base = await freePortBlock([0, 1]);
  const directory = "http://127.0.0.1:" + base;
  const origin = "http://127.0.0.1:" + (base + 1);
  const workspaces = join(root, "workspaces");
  const legacy = join(workspaces, "legacy");
  mkdirSync(legacy, { recursive: true });
  writeFileSync(join(legacy, "company-account.json"), JSON.stringify({ origin: directory, email: "a@example.test" }));
  const members = [];
  for (const [name, email] of [["ada", "a@example.test"], ["lin", "l@example.test"]]) {
    members.push({ name, email, login: await makePassword(name, "only-for-" + name) });
  }
  writeFileSync(join(root, "company-people.json"), JSON.stringify(members));
  async function launch(port: number, mode?: string) {
    const dir = port === base ? root : join(root, "client");
    mkdirSync(join(dir, "tmp"), { recursive: true });
    const env = verificationServerEnvironment(process.env, dir, port);
    if (port === base) env.OMB_PUBLIC_URL = directory;
    else Object.assign(env, { OMB_DIRECTORY_ORIGIN: directory, OMB_WORKSPACES_DIR: workspaces });
    if (mode) Object.assign(env, { OMB_WORKSPACE_MODE: mode, OMB_SERVICE_ACCOUNTS: "a@example.test" });
    const service = spawn(process.execPath, [port === base ? "server/directory-server.ts" : "server/workspace-client.ts"],
      { env, stdio: ["ignore", "pipe", "inherit"] });
    async function stop() {
      if (service.exitCode === null && !service.signalCode && service.kill()) await once(service, "exit");
    }
    onTestFinished(stop);
    await new Promise<void>(ready => service.stdout.on("data", data => {
      if (data.toString().includes(port === base ? directory : origin)) ready();
    }));
    return stop;
  }
  await launch(base);
  const closeDesktop = await launch(base + 1);
  const folders = () => readdirSync(workspaces, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
  const running = () => folders().filter(dir => existsSync(join(workspaces, dir, "listen-url.json")));
  const call = (path: string, cookie = "", body?: object) => fetch(origin + "/api/" + path, {
    method: body ? "POST" : "GET", headers: { origin, "content-type": "application/json", cookie }, body: JSON.stringify(body),
  });
  const login = async (username: string) => {
    const response = await call("workspace/login", "", { username, password: "only-for-" + username });
    expect(await response.json()).toEqual({ ok: true });
    const cookie = response.headers.getSetCookie()[0]!.split(";")[0]!;
    expect(await (await call("auth/session", cookie)).json()).toMatchObject({ workspaceUsername: username });
    return cookie;
  };
  const logout = async (cookie: string) => {
    expect((await call("auth/logout", cookie, {})).ok).toBe(true);
    expect((await call("bots?messages=0", cookie)).status).toBe(401);
  };
  async function bot(cookie: string) {
    const response = await call("bots?messages=0", cookie);
    const { bots } = await response.json() as { bots: { id: string }[] };
    return bots[0].id;
  }
  expect(await (await call("workspace/mode")).json()).toEqual({ mode: "desktop" });
  expect((await call("auth/session")).status).toBe(401);
  expect((await call("workspace/login", "", { username: "lin", password: "bad" })).status).toBe(401);
  expect(folders()).toEqual(["legacy"]);
  const ada = await login("ada");
  const original = await bot(ada);
  expect(JSON.parse(readFileSync(join(legacy, "bots.json"), "utf8"))[0].id).toBe(original);
  expect(running()).toEqual(["legacy"]);
  await logout(ada);
  expect(running()).toEqual([]);
  const lin = await login("lin");
  expect(await (await call("workspace/account", lin)).json()).toMatchObject({ connected: true, email: "l@example.test" });
  const created = await bot(lin);
  expect(created).not.toBe(original);
  expect(running()).toHaveLength(1);
  await logout(lin);
  const back = await login("ada");
  expect(await bot(back)).toBe(original);
  await logout(back);
  expect(await bot(await login("lin"))).toBe(created);
  expect(folders()).toHaveLength(2);
  expect(running()).toHaveLength(1);
  await closeDesktop();

  const stopService = await launch(base + 1, "service");
  await vi.waitFor(() => expect(running()).toEqual(["legacy"]), { timeout: 15000 });
  expect((await call("workspace/login", "", { username: "lin", password: "only-for-lin" })).status).toBe(403);
  await logout(await login("ada"));
  expect(running()).toEqual(["legacy"]);
  const pid = () => JSON.parse(readFileSync(join(legacy, "listen-url.json"), "utf8")).pid;
  const previous = pid();
  process.kill(previous, "SIGTERM");
  await vi.waitFor(() => expect(pid()).not.toBe(previous), { timeout: 15000 });
  expect(await bot(await login("ada"))).toBe(original);
  await stopService();

  await launch(base + 1, "lab");
  await vi.waitFor(() => expect(running()).toHaveLength(2), { timeout: 15000 });
  await logout(await login("lin"));
  expect(running()).toHaveLength(2);
}, hostTimeout(60000));
