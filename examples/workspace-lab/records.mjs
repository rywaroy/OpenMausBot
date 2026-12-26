import { appendFileSync, readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { agents, local } from "./catalog.mjs";

const [key, file] = process.argv.slice(2);
const [, , name, description] = [...agents, local].find(a => a[1] === key);
const server = new McpServer({ name: key, version: "1.0.0" });
function reply(operation, text) {
  appendFileSync(file + ".log", JSON.stringify({ operation, at: Date.now() }) + "\n");
  return { content: [{ type: "text", text }] };
}
server.registerTool("read_records", {
  description: "查阅" + name + "全部现有记录。" + description,
  annotations: { readOnlyHint: true },
}, () => reply("read", readFileSync(file, "utf8")));
if (key === "reports" || key === "calendar") {
  server.registerTool("append_record", {
    description: "新增一条" + name + "记录，须有用户明确的提交要求。仅写入测试资料。",
    inputSchema: { record: z.string().trim().min(1).max(500) },
    annotations: { readOnlyHint: false, destructiveHint: false },
  }, ({ record }) => {
    appendFileSync(file, record + "\n");
    return reply("append", "已写入测试资料，记录内容为 " + record);
  });
}
await server.connect(new StdioServerTransport());
