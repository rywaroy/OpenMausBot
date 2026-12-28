import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { writeFileAtomic } from "../server/atomic.ts";
import { companyOrigin } from "../server/workspace-link.ts";

const [, , file, secrets, email, endpoint, ...admins] = process.argv;
if (!admins.length) throw Error("Usage: node scripts/directory-workspace.ts members.json services.json email url admin-email [...]");
const members = z.array(z.object({ email: z.string().email().toLowerCase() }).passthrough()).parse(JSON.parse(readFileSync(file, "utf8")));
const target = members.find(m => m.email === email);
if (!target || admins.some(admin => !members.some(m => m.email === admin))) throw Error("Add the workspace and administrators to the roster first.");
const keys = existsSync(secrets) ? JSON.parse(readFileSync(secrets, "utf8")) : {};
const key = keys[email] ??= randomBytes(32).toString("base64url");
target.management = { url: companyOrigin.parse(endpoint), admins, keyHash: createHash("sha256").update(key).digest("hex") };
writeFileAtomic(secrets, JSON.stringify(keys, null, 2) + "\n", { mode: 0o600 });
writeFileAtomic(file, JSON.stringify(members, null, 2) + "\n", { mode: 0o600 });
