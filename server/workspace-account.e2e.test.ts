import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, verificationServerEnvironment } from "../scripts/control-omb.ts";
import { hostTimeout } from "./testing/host-timeout.ts";
import { freePortBlock } from "./testing/ports.ts";
import { startSignInSmtp } from "./testing/sign-in-smtp.ts";

it("joins from a running personal workspace, revokes its directory session and keeps the account binding", async ({ onTestFinished }) => {
  const client = await launchVerificationServer({});
  onTestFinished(() => client.close());
  const smtp = await startSignInSmtp();
  onTestFinished(smtp.close);
  const port = await freePortBlock([0]);
  const origin = "http://127.0.0.1:" + port;
  const email = "ada@example.test";
  const dir = join(client.info.dataDir, "directory");
  mkdirSync(dir);
  writeFileSync(join(dir, "company-people.json"), JSON.stringify([{ email, name: "Ada" }]));
  const service = spawn(process.execPath, ["server/directory-server.ts"], { env: {
    ...verificationServerEnvironment(process.env, dir, port),
    OMB_PUBLIC_URL: origin, OMB_SIGNIN_SMTP_URL: smtp.url, OMB_SIGNIN_SMTP_FROM: "signin@example.test",
  }, stdio: ["ignore", "pipe", "inherit"] });
  onTestFinished(async () => {
    if (service.kill()) await once(service, "exit");
  });
  await once(service.stdout, "data");
  const endpoint = client.info.url + "/api/workspace/account";
  const post = (action: string, extra: object = {}) => fetch(endpoint, {
    method: "POST", headers: { origin: client.info.url, "content-type": "application/json" },
    body: JSON.stringify({ origin, email, action, ...extra }),
  });
  expect(await (await post("start", { email: "other@example.test" })).json()).toEqual({ error: "member" });
  expect((await post("start")).ok).toBe(true);
  const code = /(\d{4}) (\d{4})/.exec(smtp.received.join("\n"))!.slice(1).join("");
  const file = join(client.info.dataDir, "company-link.json");
  expect(await (await post("verify", { code })).json()).toEqual({ connected: true, online: true, origin, email });
  const { cookie } = JSON.parse(readFileSync(file, "utf8"));
  const agents = () => fetch(origin + "/api/directory/agents", { headers: { origin, cookie } });
  expect((await agents()).status).toBe(200);
  expect(await (await post("logout")).json()).toMatchObject({ connected: false, revoked: true });
  expect(existsSync(file)).toBe(false);
  expect((await agents()).status).toBe(401);
  expect((await post("start", { email: "other@example.test" })).status).toBe(409);
}, hostTimeout(30000));
