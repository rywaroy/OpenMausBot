import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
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
  for (const port of [base, base + 1]) {
    const dir = port === base ? root : join(root, "client");
    mkdirSync(join(dir, "tmp"), { recursive: true });
    const env = verificationServerEnvironment(process.env, dir, port);
    if (port === base) env.OMB_PUBLIC_URL = directory;
    else Object.assign(env, { OMB_DIRECTORY_ORIGIN: directory, OMB_WORKSPACES_DIR: workspaces });
    const service = spawn(process.execPath, [port === base ? "server/directory-server.ts" : "server/workspace-client.ts"],
      { env, stdio: ["ignore", "pipe", "inherit"] });
    onTestFinished(async () => {
      if (service.kill()) await once(service, "exit");
    });
    await new Promise<void>(ready => service.stdout.on("data", data => {
      if (data.toString().includes(port === base ? directory : origin)) ready();
    }));
  }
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
  expect((await call("auth/session")).status).toBe(401);
  expect((await call("workspace/login", "", { username: "lin", password: "bad" })).status).toBe(401);
  expect(readdirSync(workspaces)).toEqual(["legacy"]);
  const ada = await login("ada");
  const original = await bot(ada);
  expect(JSON.parse(readFileSync(join(legacy, "bots.json"), "utf8"))[0].id).toBe(original);
  await logout(ada);
  const lin = await login("lin");
  expect(await (await call("workspace/account", lin)).json()).toMatchObject({ connected: true, email: "l@example.test" });
  const created = await bot(lin);
  expect(created).not.toBe(original);
  await logout(lin);
  const back = await login("ada");
  expect(await bot(back)).toBe(original);
  await logout(back);
  expect(await bot(await login("lin"))).toBe(created);
  expect(readdirSync(workspaces)).toHaveLength(2);
}, hostTimeout(60000));
