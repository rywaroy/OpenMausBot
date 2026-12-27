import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { sessionCookieName } from "../../server/request-auth.ts";
import { loadEnvironmentId } from "../../server/environment.ts";
import { SessionRegistry } from "../../server/sessions.ts";
import { namesakes } from "./namesake-cases.mjs";
import { members, directory, workspaces, teams, runner } from "./catalog.mjs";

process.umask(0o077);
const root = resolve(process.env.LAB);
const source = resolve(process.env.OMB_SOURCE);
const base = JSON.parse(readFileSync(join(source, "config.json")));
const hub = join(root, directory[0]);
const save = (dir, file, data) => writeFileSync(join(dir, file), JSON.stringify(data, null, 2));
const people = [...members, ...teams].map(([key, name]) => ({
  name, email: key + "@local.test", official: teams.some(t => t[0] === key),
  ...(process.argv.includes("--namesakes") && namesakes[key]),
}));
mkdirSync(root);
mkdirSync(hub);
const dsh = join(root, "dsh");
// DSH rewrites profiles/<name>/cordis.yml on every launch. Concurrent boots can read the empty file mid-write.
writeFileSync(dsh, `#!/bin/sh
set -eu
profile=lab-$$
cp -R "$DSH_HOME/profiles/acp" "$DSH_HOME/profiles/$profile"
exec "$@" --profile "$profile"
`, { mode: 0o700 });
const sessions = new SessionRegistry({ file: join(hub, "sessions.json"), emailScopes: () => ["client"] });
const cookieName = sessionCookieName(directory[2], loadEnvironmentId(hub));
save(hub, "company-people.json", people);
for (const [key, name] of workspaces) {
  const dir = join(root, key);
  if (dir !== hub) {
    mkdirSync(dir);
    const email = (key === runner[0] ? "owner" : key) + "@local.test";
    const { token } = sessions.issue({ companyLink: "people", email, scopes: ["client"], label: name });
    save(dir, "company-link.json", { origin: "http://127.0.0.1:" + directory[2], people: true, cookie: cookieName + "=" + token });
  }
  const inst = structuredClone(base.instances.dshNewApi);
  for (const file of ["dsh-new-api.yml", "dsh-services.yml"]) copyFileSync(join(source, file), join(dir, file));
  const restricted = readFileSync(join(dir, "dsh-services.yml"), "utf8").split("- id: mcp-resources")[0];
  writeFileSync(join(dir, "limited.yml"), restricted);
  const isolated = cli => `"${dsh}" ` + cli.replace("--profile acp", "").replaceAll(source, dir);
  inst.config.cli = isolated(inst.config.cli) + ' --patch "' + join(dir, "limited.yml") + '"';
  inst.config.textOnlyCli = isolated(inst.config.textOnlyCli);
  inst.enabled = true;
  inst.environment = { DSH_HOME: join(dir, ".dsh") };
  const cfg = {
    language: "zh", instances: { dshNewApi: inst }, onboarding: base.onboarding,
    defaultModelSelection: { instanceId: "dshNewApi", model: "agent-default" }, mcpServers: {},
  };
  if (dir === hub) cfg.signIn = { members: people.map(p => p.email) };
  save(dir, "config.json", cfg);
  execFileSync(process.execPath, ["examples/workspace-lab/seed.mjs", key, name, ...process.argv.slice(2)], {
    stdio: "inherit", env: { ...process.env, HOME: dir, OMB_DATA_DIR: dir },
  });
}
sessions.close();
