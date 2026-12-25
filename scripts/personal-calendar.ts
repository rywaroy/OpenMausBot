import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { loadCompanyLink } from "../server/company-link.ts";
import type { CalendarEntry } from "../shared/personal-plans.ts";

const [, , dir, owner] = process.argv;
if (!dir || !owner) throw new Error("Supply the personal data directory and the calendar owner's bot id.");
const calendar = join(dir, "calendar-" + owner + ".json");
const people = loadCompanyLink(dir)?.people;
const server = new McpServer({ name: "personal-calendar", version: "1.0.0" });
server.registerTool("busy_times", {
  description: "Show the owner's busy intervals in OpenMausBot for one local calendar day, without event details.",
  inputSchema: { date: z.string().date() }, annotations: { readOnlyHint: true },
}, async ({ date }) => {
  const start = new Date(date + "T00:00:00");
  const next = new Date(start);
  next.setDate(next.getDate() + 1);
  const local: CalendarEntry[] = existsSync(calendar) ? JSON.parse(readFileSync(calendar, "utf8")) : [];
  const meetings = (await people?.())?.items.flatMap(p => p.booked ?? []) ?? [];
  const busy = [...local, ...meetings].flatMap(slot => {
    const end = slot.start + slot.minutes * 60000;
    return slot.start < next.getTime() && end > start.getTime()
      ? [{ from: new Date(slot.start).toISOString(), until: new Date(end).toISOString() }] : [];
  });
  return { content: [{ type: "text", text: JSON.stringify({ date, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, busy }) }] };
});
await server.connect(new StdioServerTransport());
