import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { writeFileAtomic } from "../server/atomic.ts";
import { companyOrigin, connectWorkspace } from "../server/workspace-link.ts";
import { defaultDataDir } from "../server/data-dir.ts";

const [, , server, address, mode] = process.argv;
const email = address?.trim().toLowerCase();
const people = mode === "--people";
if (!server || !email) throw new Error("Usage: node scripts/company-login.ts https://company.example user@example.com [--people]");
const origin = companyOrigin.parse(server);
const dataDir = defaultDataDir();
const binding = join(dataDir, "company-account.json");
if (existsSync(binding)) {
  const bound = JSON.parse(readFileSync(binding, "utf8"));
  if (origin !== bound.origin || email !== bound.email) throw Error("Sign in with the account bound to this workspace.");
}
async function signIn(step: string, body: object) {
  const res = await fetch(origin + "/api/auth/email/" + step, {
    method: "POST", headers: { origin, "content-type": "application/json" }, redirect: "error",
    body: JSON.stringify(body), signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Company sign-in failed (HTTP ${res.status}).`);
  return res;
}
await signIn("start", { email });
const input = createInterface({ input: process.stdin, output: process.stdout });
const code = await input.question("Email verification code: ");
input.close();
const result = await signIn("verify", { email, code: code.trim(), companyLink: true, people, label: "Personal Agent" });
if ((await result.json() as { companyLink?: boolean }).companyLink !== true) throw new Error("Server does not support company links.");
const config = { origin, email, ...(people && { people }), cookie: result.headers.getSetCookie()[0]?.split(";")[0] };
const link = connectWorkspace(config);
if (link.exchange) await link.exchange();
const agents = await link.list();
mkdirSync(dataDir, { recursive: true });
writeFileAtomic(binding, JSON.stringify({ origin, email }), { mode: 0o600 });
writeFileAtomic(join(dataDir, "company-link.json"), JSON.stringify(config), { mode: 0o600 });
console.log(`Connected to ${origin}. ${agents.length} agents available. Restart your local OpenMausBot.`);
