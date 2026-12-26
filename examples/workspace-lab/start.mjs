import { spawn } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { workspaces } from "./catalog.mjs";

process.umask(0o077);
const root = resolve(process.env.LAB);
const children = workspaces.map(([key, name, port]) => {
  const dir = join(root, key);
  if (!existsSync(join(dir, "bots.json"))) throw Error("Run setup first.");
  const profile = join(dir, ".dsh");
  mkdirSync(join(profile, "profiles"), { recursive: true });
  copyFileSync(join(homedir(), ".dsh/.credentials.yaml"), join(profile, ".credentials.yaml"));
  cpSync(join(homedir(), ".dsh/profiles/acp"), join(profile, "profiles/acp"), { recursive: true });
  const modules = join(profile, "profiles/node_modules");
  if (!existsSync(modules)) symlinkSync(join(homedir(), ".dsh/profiles/node_modules"), modules);
  const child = spawn(process.execPath, ["server/dev-server.ts"], {
    stdio: "inherit", env: { ...process.env, HOME: dir, OMB_DATA_DIR: dir, OMB_STATIC_DIR: resolve("dist"),
      OMB_PORT: String(port), OMB_WEBHOOK_PORT: String(port + 1) },
  });
  console.log(name, "http://127.0.0.1:" + port);
  child.once("exit", () => rmSync(join(profile, ".credentials.yaml"), { force: true }));
  return child;
});
function stop() {
  for (const child of children) child.kill();
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
