import type { Server } from "node:http";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchVerificationServer, runControlOmb } from "../../scripts/control-omb.ts";
import { sessionCookieName } from "../../server/request-auth.ts";
import { SessionRegistry } from "../../server/sessions.ts";
import { loadEnvironmentId } from "../../server/environment.ts";

export async function listen(server: Server, port = 0) {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const address = server.address() as { port: number };
  return "http://127.0.0.1:" + address.port;
}

export async function api<T = unknown>(url: string, path: string, method: "GET" | "PATCH" | "POST" = "GET", body?: object) {
  const res = await fetch(url + "/api/" + path, { method, headers: { origin: url, "content-type": "application/json" }, ...(method !== "GET" && { body: JSON.stringify(body) }) });
  if (!res.ok) throw new Error(path + ": " + res.status + " " + await res.text());
  return await res.json() as T;
}

async function model(url: string, provider: string) {
  await api(url, "config", "PATCH", { openaiCompat: { key: "company-demo", url: provider + "/v1", model: "demo" } });
  await api(url, "instances/openaiCompat/refresh-models", "POST", {});
}

async function select(url: string, bot: string) {
  await runControlOmb(["set-model", "--bot", bot, "--instance", "openaiCompat", "--model", "demo", "--url", url]);
}

export async function launch(provider: string, docs: string, names: string[], cleanup: (() => Promise<void>)[]) {
  const email = "lin@example.test";
  let token = "";
  const enterprise = await launchVerificationServer({}, undefined, undefined, undefined, undefined, undefined, [], undefined, undefined, (config, dir) => {
    config.signIn = { members: [email] };
    config.mcpServers = { demo: { type: "http", url: docs, headers: {}, enabled: true } };
    const sessions = new SessionRegistry({ file: join(dir, "sessions.json"), emailScopes: () => ["client"] });
    token = sessions.issue({ companyLink: true, email, label: "Personal Agent", scopes: ["client"] }).token;
    sessions.close();
  });
  cleanup.push(() => enterprise.close());
  const { url: origin, dataDir } = enterprise.info;
  const cookie = sessionCookieName(Number(new URL(origin).port), loadEnvironmentId(dataDir)) + "=" + token;
  await model(origin, provider);
  const ids: string[] = [];
  for (const name of names) {
    const { bot } = await runControlOmb(["new-bot", "--name", name, "--url", origin]) as { bot: { id: string } };
    await select(origin, bot.id);
    ids.push(bot.id);
  }
  const publish = (services: object[]) => writeFileSync(join(dataDir, "company-services.json"), JSON.stringify(services));
  const personal = await launchVerificationServer({}, undefined, undefined, undefined, undefined, undefined, [], undefined, undefined, (_, dir) => {
    writeFileSync(join(dir, "company-link.json"), JSON.stringify({ origin, cookie }), { mode: 0o600 });
  });
  cleanup.push(() => personal.close());
  const { url } = personal.info;
  await model(url, provider);
  const { bots } = await api<{ bots: { id: string; defaultBot?: unknown }[] }>(url, "bots?messages=0");
  const owner = bots.find(b => b.defaultBot)!;
  await select(url, owner.id);
  return { origin, cookie, url, ids, publish, owner };
}
