import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { build } from "vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { z } from "zod";
import { startFakeHttpMcp } from "../../server/testing/fake-http-mcp-server.ts";
import { connectCompany } from "../../server/company-link.ts";
import { api, launch, listen } from "./runtime.ts";
import { provider, record, type Turn } from "./provider.ts";
import { classify, lookup, services } from "./services.ts";

const root = import.meta.dirname;
const temp = mkdtempSync(join(tmpdir(), "omb-company-"));
const binary = join(temp, "similarity");
const cleanup: (() => Promise<void>)[] = [];
async function stop() {
  for (const close of cleanup.reverse()) await close();
  rmSync(temp, { recursive: true, force: true });
}

const action = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ask"), codex: z.boolean().default(false), question: z.string().trim().min(1).max(1000), thread: z.string().optional() }),
  z.object({ type: z.literal("publish"), index: z.number().int().min(0).max(services.length - 1), enabled: z.boolean() }),
]);

async function run() {
  console.log("正在启动 OpenMausBot 双实例演示…");
  execFileSync("swiftc", [join(root, "similarity.swift"), "-o", binary]);
  classify(binary, "员工手册");
  const outDir = join(temp, "web");
  await build({ root, configFile: false, publicDir: false, logLevel: "error", plugins: [react(), tailwindcss({ optimize: false })],
    build: { outDir, assetsInlineLimit: 0, reportCompressedSize: false } });

  const threads: { id: string; title: string; turns: Turn[] }[] = [];
  let current: Turn | undefined;
  let final = "";
  const docs = await startFakeHttpMcp({
    tools: services.map(s => ({ name: s.tool, annotations: { readOnlyHint: true } })),
    callResult(params) {
      const { name, arguments: { query } } = params as { name: string; arguments: { query: string } };
      if (!query) return { isError: true, content: [{ type: "text", text: "query required" }] };
      const text = lookup(name, query, name === "handbook" ? classify(binary, query).text : "");
      record(current!, "执行只读查询", "MCP · demo." + name + "\n" + query);
      return { content: [{ type: "text", text }] };
    },
  });
  cleanup.push(() => docs.close());
  const model = provider(temp, binary, () => current, value => { final = value; });
  const endpoint = await listen(model);
  cleanup.push(async () => { model.close(); });
  const rt = await launch(endpoint, docs.url, services.map(s => s.name), cleanup);
  const company = connectCompany(rt);
  const catalog = services.map(({ name, sample, tool, description }, i) => ({ name, sample, tool, description, id: rt.ids[i]!, enabled: true }));
  async function publish() {
    rt.publish(catalog.filter(s => s.enabled).map(s => ({
      botId: s.id, capabilities: [s.description], lookup: { server: "demo", tool: s.tool },
    })));
    const available = await company.list();
    for (const s of catalog) s.enabled = available.some(a => a.name === s.name);
  }
  await publish();

  type History = { messages: { id: string; role: string; text?: string }[] };
  async function ask(thread: typeof threads[number], turn: Turn) {
    const path = "threads/" + thread.id + "/messages?limit=60";
    const previous = new Set((await api<History>(rt.url, path)).messages.map(m => m.id));
    await api(rt.url, "bots/" + rt.owner.id + "/messages", "POST", { threadId: thread.id, text: turn.question });
    record(turn, "个人助手收到消息", "本机 · " + thread.id);
    while (Date.now() - turn.started < (turn.codex ? 225_000 : 25_000)) {
      await wait(160);
      if (turn.error) return;
      if (!final) continue;
      const { messages } = await api<History>(rt.url, path);
      const delivered = messages.find(m => !previous.has(m.id) && m.role === "bot" && m.text === final);
      if (delivered) {
        turn.answer = delivered.text;
        return;
      }
    }
    throw new Error("会话等待超时，请重试");
  }

  const types: Record<string, string> = { html: "text/html", css: "text/css", js: "text/javascript", svg: "image/svg+xml", woff2: "font/woff2" };
  const web = createServer(async (req, res) => {
    if (req.headers.host !== new URL(origin).host) return res.writeHead(403).end();
    const path = req.url!;
    if (req.method === "GET" && (path === "/" || /^\/assets\/[\w.-]+$/.test(path))) {
      const file = path === "/" ? "index.html" : path.slice(1);
      try {
        const bytes = readFileSync(join(outDir, file));
        res.setHeader("content-type", types[file.split(".").at(-1)!] || "application/octet-stream");
        return res.end(bytes);
      } catch { return res.writeHead(404).end(); }
    }
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "no-store");
    if (path !== "/demo") return res.writeHead(404).end();
    if (req.method === "POST") {
      if (req.headers.origin !== origin) return res.writeHead(403).end();
      if (current) return res.writeHead(409).end();
      let body = "";
      for await (const chunk of req) body += chunk;
      let payload;
      try { payload = JSON.parse(body); } catch { return res.writeHead(400).end(); }
      const parsed = action.safeParse(payload);
      if (!parsed.success) return res.writeHead(400).end();
      const request = parsed.data;
      if (request.type === "publish") {
        catalog[request.index]!.enabled = request.enabled;
        await publish();
      } else {
        const turn: Turn = { question: request.question, codex: request.codex, started: Date.now(), events: [] };
        current = turn;
        final = "";
        let thread = threads.find(t => t.id === request.thread);
        if (!thread) {
          const title = turn.question.slice(0, 36);
          const { task } = await api<{ task: { threadId: string } }>(rt.url, "bots/" + rt.owner.id + "/tasks", "POST", { title });
          thread = { id: task.threadId, title, turns: [] };
          threads.unshift(thread);
        }
        thread.turns.push(turn);
        void ask(thread, turn).catch(error => {
          console.error(error);
          turn.error = "未收到完整回复，请重试。";
        }).finally(() => {
          turn.finished = Date.now();
          current = undefined;
        });
      }
    }
    res.end(JSON.stringify({ threads, catalog, busy: !!current, personal: rt.url, company: rt.origin }));
  });
  const origin = await listen(web, Number(process.env.OMB_DEMO_PORT ?? 4180));
  cleanup.push(async () => { web.close(); });
  console.log(`OpenMausBot → ${origin}   本机 ${rt.url}   企业 ${rt.origin}`);
  if (process.argv.includes("--open")) execFileSync("open", [origin]);
  await new Promise<void>(resolve => {
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
  });
}

try { await run(); } finally { await stop(); }
