import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { writeFileAtomic } from "../server/atomic.ts";

const path = join(process.argv[2]!, "published-reports.json");
const server = new McpServer({ name: "personal-reports", version: "1.0.0" });
const date = z.string().date().describe("Requested local day YYYY-MM-DD, today if unspecified");
const reports = (): Record<string, string> => existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
server.registerTool("publish_report", {
  description: "Save the owner's submitted daily report for colleagues with permission. Only publish on an explicit request from the owner.",
  inputSchema: { date, report: z.string().trim().min(1).max(10000) },
}, ({ date, report }) => {
  writeFileAtomic(path, JSON.stringify({ ...reports(), [date]: report }), { mode: 0o600 });
  return { content: [{ type: "text", text: date + " 的日报已提交。" }] };
});
server.registerTool("published_report", {
  description: "Read the submitted work report for one day.", inputSchema: { date }, annotations: { readOnlyHint: true },
}, ({ date }) => ({ content: [{ type: "text", text: date + " · " + (reports()[date] ?? "当天未提交日报。") }] }));
await server.connect(new StdioServerTransport());
