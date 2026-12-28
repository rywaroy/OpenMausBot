import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "./atomic.ts";
import { companyOrigin, type WorkspaceLink } from "./workspace-link.ts";
import { cookieMaxAgeSeconds, type SessionRegistry } from "./sessions.ts";

export const workspaceIdentity = z.object({ origin: companyOrigin, email: z.string().email().toLowerCase(), username: z.string().optional() });
export type WorkspaceClaim = { email: string; name: string; username: string; cookie?: string };
export type WorkspaceTicket = { token: string; maxAgeSeconds: number };

export function workspaceLogin(dir: string, sessions: SessionRegistry, cookieName: string) {
  const binding = join(dir, "company-account.json");
  const { origin, email, username } = workspaceIdentity.parse(JSON.parse(readFileSync(binding, "utf8")));
  const userId = "workspace:" + origin + "/" + email;
  const profile = { username: username ?? email, email };

  function listen(busy: () => boolean, current: () => WorkspaceLink | undefined, joinDirectory: (cookie: string, origin: string, email: string) => Promise<void>) {
    process.once("disconnect", () => process.kill(process.pid, "SIGTERM"));
    process.on("message", async (message: WorkspaceClaim | "busy") => {
      if (message === "busy") return process.send!({ busy: busy() });
      const { email: verified, name, username, cookie } = message;
      try {
        if (verified !== email) throw Error("Workspace identity mismatch.");
        if (cookie) await joinDirectory(cookie, origin, email);
        else if (!current()) throw Error("Workspace is disconnected.");
        if (profile.username !== username) {
          writeFileAtomic(binding, JSON.stringify({ origin, email, username }), { mode: 0o600 });
          profile.username = username;
        }
        const { session, token } = sessions.issue({ label: name, userId, scopes: ["admin", "client"], cookieOnly: true });
        process.send!({ token, maxAgeSeconds: cookieMaxAgeSeconds(session) } satisfies WorkspaceTicket);
      } catch (error) {
        console.warn("Workspace sign-in failed", error instanceof Error ? error.name : "unknown");
        process.send!(null);
      }
    });
    process.send!({ cookieName });
  }
  return { listen, origin, profile, userId };
}
