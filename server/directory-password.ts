import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { z } from "zod";

export const loginName = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/);
export const passwordRequest = z.object({ username: loginName, password: z.string().min(1).max(256) });
export const passwordRecord = z.object({
  username: loginName, salt: z.string().regex(/^[a-f0-9]{32}$/), digest: z.string().regex(/^[a-f0-9]{64}$/),
});

function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, Buffer.from(salt, "hex"), 32, { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 },
      (error, key) => error ? reject(error) : resolve(key));
  });
}

export async function makePassword(username: string, password: string) {
  const salt = randomBytes(16).toString("hex");
  return { username: loginName.parse(username), salt, digest: (await derive(password, salt)).toString("hex") };
}

export async function correctPassword(password: string, account?: z.infer<typeof passwordRecord>) {
  const key = await derive(password, account?.salt ?? "0".repeat(32));
  return !!account && timingSafeEqual(key, Buffer.from(account.digest, "hex"));
}
