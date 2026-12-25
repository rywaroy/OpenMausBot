import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const library = new McpServer({ name: "document-library", version: "1.0.0" });
const files = process.argv.slice(2);
const annotations = { readOnlyHint: true };
const text = (text: string) => ({ content: [{ type: "text" as const, text }] });
library.registerTool("list_documents", {
  description: "List documents in the shared library by title, filename and document ID.", annotations,
}, () => text(JSON.stringify(files.map((file, id) => ({
  id, filename: basename(file), title: readFileSync(file, "utf8").split("\n", 1)[0],
})))));
library.registerTool("read_document", {
  description: "Read the full text of a library document by the ID returned by list_documents.",
  annotations, inputSchema: { id: z.number().int().min(0).max(files.length - 1) },
}, ({ id }) => text(readFileSync(files[id]!, "utf8")));
await library.connect(new StdioServerTransport());
