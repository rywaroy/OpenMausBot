import { appendFileSync, readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { agents, local } from "./catalog.mjs";

const identityKey = "openmausbot.dev/identity";
const _meta = process.argv.includes("--identity") ? { [identityKey]: true } : undefined;
const [key, file] = process.argv.slice(2);
const [, , name, description] = [...agents, local].find(a => a[1] === key);
const server = new McpServer({ name: key, version: "1.0.0" });
function reply(operation, text, identity) {
  appendFileSync(file + ".log", JSON.stringify({ operation, at: Date.now(), identity }) + "\n");
  return { content: [{ type: "text", text }] };
}
server.registerTool("read_records", {
  _meta, description: "查阅" + name + "全部现有记录。" + description,
  annotations: { readOnlyHint: true },
}, extra => reply("read", readFileSync(file, "utf8"), extra._meta?.[identityKey]));
if (key === "reports" || key === "calendar") {
  server.registerTool("append_record", {
    _meta, description: "新增一条" + name + "记录，须有用户明确的提交要求。仅写入测试资料。" +
      (_meta ? "工具自动从会话记录提交人。record 只填写业务正文，省略提交人和署名。" : ""),
    inputSchema: { record: z.string().trim().min(1).max(500) },
    annotations: { readOnlyHint: false, destructiveHint: false },
  }, ({ record }, extra) => {
    const identity = extra._meta?.[identityKey];
    if (_meta && !identity) throw Error("A directory identity is required to submit a record.");
    const entry = identity ? JSON.stringify({ 提交人: identity.user.name, 正文: record }) : record;
    appendFileSync(file, entry + "\n");
    return reply("append", "已写入测试资料，记录内容为 " + entry, identity);
  });
}
await server.connect(new StdioServerTransport());
