import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Store } from "../server/store.ts";
import { writeFileAtomic } from "../server/atomic.ts";

const role = process.argv[2];
const dir = process.env.OMB_DATA_DIR;
if (!dir || !["personal", "company"].includes(role!)) throw new Error("Supply OMB_DATA_DIR and either personal or company.");
const file = join(dir, "config.json");
const cfg = JSON.parse(readFileSync(file, "utf8"));
const engine = cfg.instances.dshNewApi;
if (engine?.driver !== "customAcp") throw new Error("Configure the dshNewApi instance before provisioning.");
const patch = join(dir, "dsh-services.yml");
const disabled = ["todo", "goal", "plugin-manager", "bash", "pwsh", "fs", "fs-search", "jobs", "agent-team", "subagent-control", "subagent", "subagent-fork", "workflow", "web", "skill", "working-directory"];
const textProfile = [
  ...disabled.map(name => "- id: tool-" + name + "\n  disabled: true"),
  "- id: mcp-resources\n  disabled: true",
  "- id: system-prompt\n  config:\n    personaPrefix: You are a text-only reasoning engine. Return only the requested text. The caller handles all actions.",
].join("\n") + "\n";
if (process.argv.includes("--refresh-profile")) {
  writeFileAtomic(patch, textProfile, { mode: 0o600 });
  process.exit(0);
}
const modelSelection = { instanceId: "dshNewApi", model: "agent-default" };
const store = new Store(() => modelSelection, undefined, () => "customAcp", "zh");
const finance = {
  name: "财务 Agent",
  description: "境外差旅费用制度查询，员工海外公务旅行的酒店住宿报销标准、限额及所需凭证（示例制度）",
  soul: "仅根据本次查询返回的制度回答。开头明确标注演示制度，保留原币种、适用范围、报销条件和条款编号。缺少适用条款就说明缺少依据，禁止猜测。",
  tool: "expense_policy",
};
if (role === "company" && process.argv.includes("--add-finance")) {
  const path = join(dir, "company-services.json");
  const services: { botId: string }[] = JSON.parse(readFileSync(path, "utf8"));
  if (!cfg.mcpServers?.["company-travel"] || store.bots.some(bot => bot.name === finance.name)) {
    throw new Error("Use a provisioned company workspace without a finance agent.");
  }
  const { tool, ...profile } = finance;
  const bot = store.createBot({ ...profile, modelSelection, visibility: "everyone" }, { seedMessages: false });
  store.patchBot(bot.id, { mcpServers: ["company-travel"] });
  const lookup = { server: "company-travel", tool };
  writeFileAtomic(path, JSON.stringify([...services, { botId: bot.id, capabilities: [finance.description], textOnlyAcp: true, lookup }], null, 2), { mode: 0o600 });
  console.log("Published", bot.name, bot.id);
  process.exit(0);
}
const upgrade = role === "personal" && process.argv.includes("--upgrade");
if (!upgrade && !store.needsSeed()) throw new Error("Provisioning requires an empty workspace.");
cfg.language = "zh";
cfg.defaultModelSelection = modelSelection;
for (const [id, instance] of Object.entries(cfg.instances)) (instance as { enabled: boolean }).enabled = id === modelSelection.instanceId;
cfg.mcpServers ??= {};
const create = (name: string, description: string, soul: string) => store.createBot({
  name, description, soul, modelSelection, ...(role === "company" && { visibility: "everyone" as const }),
}, { seedMessages: false });

writeFileAtomic(patch, textProfile, { mode: 0o600 });
if (role === "company") {
  const desk = create("企业服务台", "企业公共 Agent 使用说明", "指导同事从个人工作区联系翻译、天气、机票、财务 Agent。介绍服务范围，提醒同事在个人工作区提交请求。");
  store.patchBot(desk.id, { defaultBot: {}, welcomed: true, mcpServers: [] });
  store.setChiefOfStaff(desk.id);
  const tools = "company-travel";
  cfg.mcpServers[tools] = { type: "http", url: "http://127.0.0.1:" + (process.env.OMB_COMPANY_TOOLS_PORT ?? 8910) + "/mcp", enabled: true, headers: {} };
  engine.config.cli += ' --patch "' + patch + '"';
  const services = [
    { ...finance, queryInstruction: undefined },
    { name: "翻译 Agent", description: "多语翻译与商务润色", soul: "根据用户指定的目标语言翻译。保留专有名词、数字和格式。只输出译文，除非用户要求解释。" },
    { name: "天气 Agent", description: "实时天气与七日预报", soul: "根据 Open-Meteo 的实际查询结果回答，注明城市、日期和来源。缺少地点时询问城市。没有数据的日期请明确说明。", tool: "forecast",
      queryInstruction: "Extract one city name only. Return ? if missing." },
    { name: "机票 Agent", description: "行程规划与携程机票查询", soul: "根据已返回的携程链接给出日期、城市和可点击的查询链接。价格、余票和出票状态以携程为准。参数不全时请用户补充。", tool: "flight_search",
      queryInstruction: "Extract origin and destination IATA city codes and local departure date. Return only AAA BBB YYYY-MM-DD. Use BJS for Beijing, SHA for Shanghai. Return ? if any field is missing." },
  ].map(({ name, description, soul, tool, queryInstruction }) => {
    const bot = create(name, description, soul);
    store.patchBot(bot.id, { mcpServers: tool ? [tools] : [] });
    return { botId: bot.id, capabilities: [description], textOnlyAcp: true,
      ...(tool && { lookup: { server: tools, tool, queryInstruction } }) };
  });
  writeFileAtomic(join(dir, "company-services.json"), JSON.stringify(services, null, 2), { mode: 0o600 });
} else {
  const name = process.argv[3];
  if (!name || !existsSync(join(dir, "company-link.json"))) throw new Error("Supply the owner's name and configure company-link.json with people enabled.");
  engine.config.textOnlyCli = engine.config.cli + ' --patch "' + patch + '"';
  const docs = upgrade ? store.bots.find(b => b.name === "文档助手")! : create("文档助手", "在本机撰写和整理 Markdown 文档", "在自己的工作区编写、保存 Markdown 文档，交付文件时附上文件。");
  const calendar = upgrade ? store.bots.find(b => b.name === "日历助手")! : create("日历助手", "查询我的空闲时间", "用 busy_times 查询本人的 OpenMausBot 日历。按本地时间报告空闲时段。");
  const report = store.bots.find(b => b.name === "日报助手") ?? create("日报助手", "提交与查询已共享的工作日报", "用户明确要求提交或发布日报时才用 publish_report。查询已提交日报用 published_report。按本地日期操作，未提交时如实说明。");
  const soul = "日常问题直接回答。先确定数据属于谁。只要涉及其他人的数据，即使本机有同类助手也只调用 use_capability，target 用该同事的 remote-person 标识，先用 search_directory 检索人员、能力和企业服务。单方调用用 invoke，查共同选项用 match，明确安排才用 propose，无需用户填表或联系对方。企业服务用 coordinate_bots，自己的日历、日报、文档交给对应私有助手。";
  const me = upgrade ? store.bots.find(b => b.defaultBot)! : create(name + "的个人 Agent", "处理日常工作，调用同事授权的能力和企业服务", soul);
  store.patchBot(me.id, { soul, description: "处理日常工作，调用同事授权的能力和企业服务" });
  store.patchBot(report.id, { description: "仅管理本人提交的工作日报", mcpServers: ["personal-reports"] });
  cfg.mcpServers["personal-reports"] = {
    command: process.execPath, args: [fileURLToPath(new URL("./personal-reports.ts", import.meta.url)), dir], env: {}, bot: report.id, enabled: true,
  };
  const readers = process.argv.slice(4).filter(arg => arg !== "--upgrade");
  writeFileAtomic(join(dir, "personal-capabilities.json"), JSON.stringify([
    { readers, botId: calendar.id, server: "personal-calendar", tool: "free_times", description: "查询空闲时间或协商共同时间", commit: "save_time" },
    { readers, botId: report.id, server: "personal-reports", tool: "published_report", description: "查询已提交的工作日报" },
  ], null, 2), { mode: 0o600 });
  store.patchBot(me.id, { defaultBot: {}, welcomed: true, mcpServers: [] });
  store.setChiefOfStaff(me.id);
  store.patchBot(docs.id, { mcpServers: [] });
  store.patchBot(calendar.id, { description: "查询本人日历中的空闲时间", mcpServers: ["personal-calendar"] });
  cfg.mcpServers["personal-calendar"] = {
    command: process.execPath, args: [fileURLToPath(new URL("./personal-calendar.ts", import.meta.url)), dir, me.id], env: {}, bot: calendar.id, enabled: true,
  };
}
writeFileAtomic(file, JSON.stringify(cfg, null, 2), { mode: 0o600 });
console.log(store.bots.map(b => [b.name, b.modelSelection.instanceId]));
