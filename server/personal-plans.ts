import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CompanyLink } from "./company-link.ts";
import { PASS, type RouteHandler } from "./routes/pass.ts";
import { peerExchangeRoute } from "./peer-exchange.ts";
import type { Appointment } from "../shared/personal-plans.ts";

export function personalRoutes(dataDir: string, company: CompanyLink | undefined, personal: (id: string) => boolean): RouteHandler {
  const exchange = peerExchangeRoute(dataDir);
  return async ctx => {
    const { path, method, res, auth, json } = ctx;
    if (path === "/api/company/exchanges") return exchange(ctx);
    if (path === "/api/company/people" && method === "GET") {
      if (auth.kind !== "session" || !auth.session.email || auth.session.companyLink !== "people") return json(res, 403, { error: "People access required." });
      const email = auth.session.email;
      const file = join(dataDir, "company-conversations.json");
      const existing: { from: string; to: string; booked?: Appointment }[] = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
      return json(res, 200, { items: existing.filter(x => x.from === email || x.to === email).map(x => ({ booked: x.booked })) });
    }
    const match = /^\/api\/bots\/([\w-]+)\/capabilities$/.exec(path);
    if (!match || method !== "GET") return PASS;
    if (!company || !auth.scopes.includes("admin") || !personal(match[1]!)) return json(res, 403, { error: "Owner only." });
    const agents = await company.list();
    return json(res, 200, { services: agents.filter(a => !a.id.startsWith("person-")), people: agents.filter(a => a.id.startsWith("person-")) });
  };
}
