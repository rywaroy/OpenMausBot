import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { loadWorkspaceLink } from "../server/workspace-link.ts";
import { writeFileAtomic } from "../server/atomic.ts";
import { overlaps, type CalendarEntry } from "../shared/personal-plans.ts";

const [, , dir, owner] = process.argv;
if (!dir || !owner) throw new Error("Supply the personal data directory and the calendar owner's bot id.");
const calendar = join(dir, "calendar-" + owner + ".json");
const people = loadWorkspaceLink(dir)?.people;
const server = new McpServer({ name: "personal-calendar", version: "1.0.0" });
const local = (): CalendarEntry[] => existsSync(calendar) ? JSON.parse(readFileSync(calendar, "utf8")) : [];
const busyIntervals = async () => [...local(), ...((await people?.())?.items.flatMap(p => p.booked ?? []) ?? [])];
server.registerTool("busy_times", {
  description: "Show the owner's busy intervals in OpenMausBot for one local calendar day, without event details.",
  inputSchema: { date: z.string().date() }, annotations: { readOnlyHint: true },
}, async ({ date }) => {
  const start = new Date(date + "T00:00:00");
  const next = new Date(start);
  next.setDate(next.getDate() + 1);
  const busy = (await busyIntervals()).flatMap(slot => {
    const end = slot.start + slot.minutes * 60000;
    return slot.start < next.getTime() && end > start.getTime()
      ? [{ from: new Date(slot.start).toISOString(), until: new Date(end).toISOString() }] : [];
  });
  return { content: [{ type: "text", text: JSON.stringify({ date, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, busy }) }] };
});
const window = {
  date: z.string().date().describe("First local day YYYY-MM-DD. Use tomorrow if arranging without a date."),
  start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).describe("Earliest local start HH:mm. Lunch 11:30, afternoon 13:00, default 09:00."),
  end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).describe("Latest local END HH:mm. Lunch 14:00, afternoon and default 18:00. For an exact time use start plus duration."),
  minutes: z.number().int().min(5).max(480).describe("Duration in minutes, 60 for meals, 30 for free time lookup."),
  title: z.string().max(100).describe("Short activity in request language, e.g. 午餐, or empty for a lookup."),
  place: z.string().max(120).describe("Location or empty string."),
  preferred: z.string().describe("Preferred start HH:mm, noon for lunch, empty if no preference."),
};
type Window = { [K in keyof typeof window]: z.infer<(typeof window)[K]> };
async function choices(w: Window) {
  const first = new Date(w.date + "T" + w.start).getTime();
  const end = new Date(w.date + "T" + w.end).getTime();
  const busy = await busyIntervals();
  const options = [];
  const time = (ms: number) => new Date(ms).toTimeString().slice(0, 5);
  for (let start = first; start + w.minutes * 60000 <= end; start += 1800000) {
    if (start <= Date.now() || busy.some(e => overlaps(e, { start, minutes: w.minutes, place: w.place }))) continue;
    const label = [w.title, w.date, time(start) + "–" + time(start + w.minutes * 60000), w.place].filter(Boolean).join(" · ");
    const option = { key: String(start), label };
    if (w.preferred === time(start)) options.unshift(option);
    else options.push(option);
  }
  return options;
}
server.registerTool("free_times", {
  description: "Return available intervals only.", inputSchema: window, annotations: { readOnlyHint: true },
}, async args => {
  const options = await choices(args);
  return { content: [{ type: "text", text: options.map(o => o.label).join("\n") || "没有可用时段。" }], structuredContent: { options } };
});
if (process.env.OMB_APPROVED_CAPABILITY === "1") server.registerTool("save_time", {
  description: "Record a mutually confirmed option.",
  inputSchema: { ...window, id: z.string().uuid(), option: z.object({ key: z.string(), label: z.string() }) },
}, async ({ id, option, ...args }) => {
  const entries = local();
  if (!entries.some(e => e.id === id)) {
    if (!(await choices(args)).some(o => o.key === option.key && o.label === option.label)) {
      return { content: [{ type: "text", text: "这个时段已有冲突，未写入日历。" }] };
    }
    entries.push({ id, title: args.title, minutes: args.minutes, start: Number(option.key), place: args.place });
    writeFileAtomic(calendar, JSON.stringify(entries), { mode: 0o600 });
  }
  return { content: [{ type: "text", text: "已写入你的日历：" + option.label }] };
});
await server.connect(new StdioServerTransport());
