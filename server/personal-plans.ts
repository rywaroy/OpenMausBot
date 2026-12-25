import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CompanyLink } from "./company-link.ts";
import { PASS, type RouteHandler } from "./routes/pass.ts";
import { collaboratorChange } from "./directory-sync.ts";
import { directoryQuery } from "../shared/company-directory.ts";
import type { Appointment } from "../shared/personal-plans.ts";

export function personalRoutes(dataDir: string, company: CompanyLink | undefined, ownerFor: (id: string) => string | undefined): RouteHandler {
  return async ctx => {
    const { path, method, res, auth, json } = ctx;
    if (path === "/api/company/people" && method === "GET") {
      if (auth.kind !== "session" || !auth.session.email || auth.session.companyLink !== "people") return json(res, 403, { error: "People access required." });
      const email = auth.session.email;
      const file = join(dataDir, "company-conversations.json");
      const existing: { from: string; to: string; booked?: Appointment }[] = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
      return json(res, 200, { items: existing.filter(x => x.from === email || x.to === email).map(x => ({ booked: x.booked })) });
    }
    const match = /^\/api\/bots\/([\w-]+)\/(capabilities|directory)$/.exec(path);
    if (!match) return PASS;
    const owner = ownerFor(match[1]!);
    if (!company || !auth.scopes.includes("admin") || owner === undefined || (owner && match[2] === "capabilities")) return json(res, 403, { error: "Owner only." });
    if (match[2] === "directory" && method === "PUT") {
      const input = collaboratorChange.safeParse(await ctx.readBody(ctx.req, 2048));
      if (!input.success) return json(res, 400, { error: "Invalid directory target." });
      const ok = await company.pin(input.data.target, input.data.saved, owner);
      return json(res, ok ? 200 : 404, { ok });
    }
    if (method !== "GET") return PASS;
    if (match[2] === "directory") {
      const input = directoryQuery.safeParse(Object.fromEntries(ctx.url.searchParams));
      if (!input.success) return json(res, 400, { error: "Invalid directory query." });
      return json(res, 200, await company.search({ ...input.data, kind: owner ? "company" : input.data.kind, savedOnly: ctx.url.searchParams.has("saved") }, ctx.url.searchParams.has("refresh"), owner));
    }
    const agents = await company.list();
    return json(res, 200, { services: agents.filter(a => !a.id.startsWith("person-")), people: agents.filter(a => a.id.startsWith("person-")) });
  };
}
