import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../", import.meta.url));
const base = process.env.OMB_COMPANY_DIR ?? join(homedir(), ".openmausbot-company");
const manifest = join(base, "workspaces.json");
const profile = z.object({ dir: z.string().regex(/^[\w-]+$/), port: z.number().int().min(1024).max(65534) });
const extra = existsSync(manifest) ? profile.array().parse(JSON.parse(readFileSync(manifest, "utf8"))) : [];
const profiles = [
  ...extra.map(({ dir, port }) => ({ dir: join(base, dir), port })),
  { dir: join(base, "company"), port: 8899 },
  { dir: join(base, "ming"), port: 8999 },
  { dir: process.env.OMB_DATA_DIR ?? join(homedir(), ".openmausbot-dev"), port: 8799 },
];
const dist = process.env.OMB_STATIC_DIR ?? join(repo, "dist");
if (!existsSync(join(dist, "index.html"))) throw new Error("Build the web app first.");
for (const { dir } of profiles) {
  if (!existsSync(join(dir, "bots.json"))) throw new Error("Provision the workspace at " + dir + " first.");
}
const tools = spawn(process.execPath, ["scripts/company-tools.ts"], { cwd: repo, stdio: "inherit" });
const children = [tools, ...profiles.map(({ dir, port }) => spawn(process.execPath, ["server/dev-server.ts"], {
  cwd: repo, stdio: "inherit",
  env: { ...process.env, OMB_DATA_DIR: dir, OMB_STATIC_DIR: dist, OMB_PORT: String(port), OMB_WEBHOOK_PORT: String(port + 1) },
}))];
const stop = () => {
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
for (const child of children) child.on("exit", code => {
  if (code) process.exitCode = code;
  stop();
});
