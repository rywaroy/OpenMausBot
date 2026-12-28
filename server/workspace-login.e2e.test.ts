import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { verificationServerArgs, verificationServerEnvironment } from "../scripts/control-omb.ts";
import { makePassword } from "./directory-password.ts";
import { freePortBlock } from "./testing/ports.ts";
import { hostTimeout } from "./testing/host-timeout.ts";

it("authenticates on either local port, binds the right owner, and revokes the signed-out browser", async ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), "omb-account-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const base = await freePortBlock([0, 1, 2, 3, 4, 5]);
  const url = (port: number) => "http://127.0.0.1:" + port;
  const workspaces = [
    { port: base + 2, username: "ada", email: "ada@example.test" },
    { port: base + 4, username: "lin", email: "lin@example.test" },
  ];
  const path = join(root, "login.json");
  writeFileSync(path, JSON.stringify({ origin: url(base), workspaces }));
  const members = [];
  for (const { username, email } of workspaces) {
    members.push({ name: username, email, login: await makePassword(username, "only-for-" + username) });
  }
  writeFileSync(join(root, "company-people.json"), JSON.stringify(members));
  for (const port of [base, base + 2, base + 4]) {
    const dir = port === base ? root : join(root, String(port));
    mkdirSync(join(dir, "tmp"), { recursive: true });
    const env = verificationServerEnvironment(process.env, dir, port);
    if (port === base) env.OMB_PUBLIC_URL = url(base);
    else env.OMB_WORKSPACE_LOGIN = path;
    const service = spawn(process.execPath, port === base ? ["server/directory-server.ts"] : verificationServerArgs(env),
      { env, stdio: ["ignore", "pipe", "inherit"] });
    onTestFinished(async () => {
      if (service.kill()) await once(service, "exit");
    });
    await new Promise<void>(ready => service.stdout.on("data", data => {
      if (data.toString().includes(url(port))) ready();
    }));
  }
  const post = (port: number, route: string, body: object, cookie = "") => fetch(url(port) + "/api/" + route, {
    method: "POST", headers: { origin: url(port), "content-type": "application/json", cookie }, body: JSON.stringify(body),
  });
  const me = (port: number, cookie = "") => fetch(url(port) + "/api/auth/session", { headers: { cookie } });
  expect((await me(base + 2)).status).toBe(401);
  expect((await post(base + 2, "workspace/login", { username: "lin", password: "bad" })).status).toBe(401);
  for (const { port, username, email } of workspaces) {
    const other = port === base + 2 ? base + 4 : base + 2;
    const login = await post(other, "workspace/login", { username, password: "only-for-" + username });
    expect(await login.json()).toEqual({ port });
    const cookie = login.headers.getSetCookie()[0]!.split(";")[0]!;
    expect((await me(other, cookie)).status).toBe(401);
    expect(await (await me(port, cookie)).json()).toMatchObject({ workspaceUsername: username });
    const account = await fetch(url(port) + "/api/workspace/account", { headers: { cookie } });
    expect(await account.json()).toMatchObject({ connected: true, email });
    expect((await post(port, "auth/logout", {}, cookie)).ok).toBe(true);
    expect((await me(port, cookie)).status).toBe(401);
  }
}, hostTimeout(40000));
