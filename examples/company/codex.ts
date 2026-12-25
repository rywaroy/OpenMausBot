import { execFile } from "node:child_process";
import { z } from "zod";
import { services } from "./services.ts";

const decision = z.object({ service: z.enum(["handbook", "flights", "translate", "local"]), message: z.string().min(1) });

export function generate(cwd: string, prompt: string) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile("codex", [
      "exec", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check", "-s", "read-only",
      "-c", "features.shell_tool=false", "-c", 'model_provider="openai-http"',
      "-c", 'model_providers.openai-http={name="OpenAI",requires_openai_auth=true,wire_api="responses",supports_websockets=false}',
      "-c", 'model_reasoning_effort="low"', "-",
    ], { cwd, timeout: 95_000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      if (error) reject(new Error("Codex 调用失败，请检查登录和网络"));
      else resolve(stdout.trim());
    });
    child.stdin!.end("不要调用任何工具，也不要访问文件。只处理以下文本任务。\n" + prompt);
  });
}

export async function decide(cwd: string, question: string) {
  const raw = await generate(cwd, [
    '你是个人助手。只返回 JSON 对象 {"service":"服务代号","message":"文本"}，不要代码块。',
    '普通对话或其他问题使用 local，message 为直接给用户的简短中文回答。公司内部事务必须委托相应服务，message 只包含需要转交的问题，保留原意、城市、时间和翻译原文。演示只读，无预订能力。',
    ...services.map(s => s.tool + "：" + s.description),
    "用户消息 " + JSON.stringify(question),
  ].join("\n"));
  return decision.parse(JSON.parse(raw));
}
