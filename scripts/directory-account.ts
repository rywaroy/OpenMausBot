import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { writeFileAtomic } from "../server/atomic.ts";
import { loginName, makePassword, passwordRecord } from "../server/directory-password.ts";

const [, , path, address, name] = process.argv;
if (!path || !address || !name) throw Error("Usage: node scripts/directory-account.ts members.json email username");
const email = address.trim().toLowerCase();
const username = loginName.parse(name);
const members = z.array(z.object({
  email: z.string().email().toLowerCase(), login: passwordRecord.optional(),
}).passthrough()).parse(JSON.parse(readFileSync(path, "utf8")));
const member = members.find(row => row.email === email);
if (!member) throw Error("Add this email to the member roster first.");
if (members.some(row => row !== member && row.login?.username === username)) throw Error("Username already assigned.");
const password = randomBytes(15).toString("base64url");
member.login = await makePassword(username, password);
writeFileAtomic(path, JSON.stringify(members, null, 2) + "\n", { mode: 0o600 });
console.log(password);
