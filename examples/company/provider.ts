import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { decide, generate } from "./codex.ts";
import { classify, services } from "./services.ts";

export interface Turn {
  question: string;
  codex: boolean;
  forwarded?: string;
  started: number;
  events: { label: string; detail: string; at: number }[];
  service?: string;
  answer?: string;
  error?: string;
  finished?: number;
}

export function record(turn: Turn, label: string, detail: string) {
  turn.events.push({ label, detail, at: Date.now() });
}

interface Completion {
  stream: boolean;
  messages: { role: string; content: string }[];
  tools?: { function: { name: string } }[];
}

function tool(name: string, args: object) {
  return { tool_calls: [{ index: 0, id: randomUUID(), type: "function", function: { name, arguments: JSON.stringify(args) } }] };
}

export function provider(cwd: string, binary: string, active: () => Turn | undefined, final: (text: string) => void) {
  async function complete(request: Completion) {
    const last = request.messages.at(-1)!;
    const text = last.content;
    if (!request.tools?.length) {
      if (text.startsWith("You are ") && text.includes("Answer this one company request.")) {
        const { message, evidence } = JSON.parse(text.split("\n").at(-1)!);
        const turn = active()!;
        if (turn.codex && turn.service === "中英翻译") {
          record(turn, "Codex 正在翻译", "中英翻译 · 仅发送待译内容");
          return { content: await generate(cwd, "你是中英翻译员。仅输出译文。翻译请求 " + JSON.stringify(message)) };
        }
        return { content: evidence };
      }
      return { content: text.includes("ACK or NEEDS") ? "NEEDS" : "企业协作" };
    }
    const turn = active()!;
    const finish = (content: string) => {
      final(content);
      return { content };
    };
    if (last.role === "tool") {
      const response = JSON.parse(text);
      if (!response.ok) return finish("这次调用未完成，请检查企业服务后重试。");
      if (response.result.startsWith("{")) {
        const { receipts } = JSON.parse(response.result);
        const receipt = receipts[0];
        if (!receipt.requestId) return finish("派单失败，请检查企业服务。");
        record(turn, "派单已接收", "coordinate_bots · " + receipt.requestId);
        return { content: "正在请" + receipt.botName + "处理。" };
      }
      const lines = response.result.split("\n").filter((line: string) => line.includes("[id: remote-company-"));
      record(turn, "读取企业目录", "list_bots · " + lines.length + " 项可用服务");
      const target = lines.find((line: string) => line.startsWith("- " + turn.service + " ("));
      if (!target) return finish(turn.service + "当前未发布。请在企业服务中重新发布后再试。");
      const id = target.match(/\[id: (remote-company-[\w-]+),/)[1];
      record(turn, "请求" + turn.service, turn.forwarded!);
      return tool("agents_coordinate_bots", { bot_ids: [id], message: turn.forwarded });
    }
    if (turn.service) {
      const report = text.match(/What @.+ \(another server\) said: (".*")\nThat is @/);
      if (!report) return finish("服务未返回结果，请稍后重试。");
      const answer = JSON.parse(report[1]!).split("\n\n").slice(1).join("\n\n");
      record(turn, "收到" + turn.service + "回复", answer);
      return finish(answer);
    }
    if (turn.codex) {
      record(turn, "Codex 正在分析需求", "个人助手 · 仅发送本条消息和服务说明");
      const choice = await decide(cwd, turn.question);
      if (choice.service === "local") return finish(choice.message);
      turn.service = services.find(s => s.tool === choice.service)!.name;
      turn.forwarded = choice.message;
      record(turn, "Codex 选择了" + turn.service, choice.message);
      return tool("agents_list_bots", {});
    }
    if (/^(hi|hello|hey|你好啊?|您好|嗨|早上好|在吗)[，,！!。.？?\s]*$/i.test(turn.question)) {
      record(turn, "个人助手直接回复", "日常问候 · 未请求企业目录");
      return finish("你好，我是你的个人助手。可以帮你查公司制度、翻译商务短句，或比较模拟航班。");
    }
    const match = classify(binary, turn.question);
    if (match.score < 0.78) {
      record(turn, "留在本机", "没有匹配到合适的企业能力");
      return finish("我还没找到合适的服务。试试问「出差住宿怎么报销？」或「明天从北京飞上海有哪些航班？」");
    }
    turn.forwarded = turn.question;
    turn.service = services[match.index]!.name;
    record(turn, "匹配到" + turn.service, "本机句向量相似度 " + match.similarity.toFixed(2) + " · " + match.text);
    return tool("agents_list_bots", {});
  }

  return createServer(async (req, res) => {
    if (req.headers.authorization !== "Bearer company-demo") return res.writeHead(401).end();
    if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "demo" }] }));
    if (req.url !== "/v1/chat/completions") return res.writeHead(404).end();
    try {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const request: Completion = JSON.parse(raw);
      const message = await complete(request);
      const choice = { index: 0, finish_reason: "tool_calls" in message ? "tool_calls" : "stop" };
      if (request.stream) {
        res.setHeader("content-type", "text/event-stream");
        res.end("data: " + JSON.stringify({ choices: [{ ...choice, delta: message }] }) + "\n\ndata: [DONE]\n\n");
      } else {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ choices: [{ ...choice, message: { role: "assistant", ...message } }] }));
      }
    } catch (error) {
      console.error(error);
      const turn = active();
      if (turn) turn.error = "处理失败，请检查模型连接后重试。";
      res.writeHead(500).end();
    }
  });
}
