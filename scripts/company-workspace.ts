import { existsSync, readFileSync, writeFileSync } from "node:fs";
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
const modelSelection = { instanceId: "dshNewApi", model: "agent-default" };
const store = new Store(() => modelSelection, undefined, () => "customAcp", "zh");
if (!store.needsSeed()) throw new Error("Provisioning requires an empty workspace.");
cfg.language = "zh";
cfg.defaultModelSelection = modelSelection;
for (const [id, instance] of Object.entries(cfg.instances)) (instance as { enabled: boolean }).enabled = id === modelSelection.instanceId;
cfg.mcpServers ??= {};
const create = (name: string, description: string, soul: string) => store.createBot({
  name, description, soul, modelSelection, ...(role === "company" && { visibility: "everyone" as const }),
}, { seedMessages: false });

if (role === "company") {
  const desk = create("企业服务台", "企业公共 Agent 使用说明", "指导同事从个人工作区联系翻译、天气、机票 Agent。介绍服务范围，提醒同事在个人工作区提交请求。");
  store.patchBot(desk.id, { defaultBot: {}, welcomed: true, mcpServers: [] });
  store.setChiefOfStaff(desk.id);
  const tools = "company-travel";
  cfg.mcpServers[tools] = { type: "http", url: "http://127.0.0.1:" + (process.env.OMB_COMPANY_TOOLS_PORT ?? 8910) + "/mcp", enabled: true, headers: {} };
  const patch = join(dir, "dsh-services.yml");
  const disabled = ["plugin-manager", "bash", "pwsh", "fs", "fs-search", "jobs", "agent-team", "subagent-control", "subagent", "subagent-fork", "workflow", "web", "skill", "working-directory"];
  writeFileSync(patch, disabled.map(name => "- id: tool-" + name + "\n  disabled: true\n").join(""), { mode: 0o600 });
  engine.config.cli += ' --patch "' + patch + '"';
  const services = [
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
  const docs = create("文档助手", "在本机撰写和整理 Markdown 文档", "在自己的工作区编写、保存 Markdown 文档，交付文件时附上文件。飞书发布需要另行连接账号，仅在实际发布成功后返回文档链接。");
  const calendar = create("日历助手", "查询我的空闲时间", "用 busy_times 查询本人的 OpenMausBot 日历。按本地时间报告空闲时段，只向同事分享用户明确选择的候选时间。");
  const me = create(name + "的个人 Agent", "处理日常工作、联系同事和调用企业服务", "你是本人的个人助手。日常对话直接回答。遇到翻译、天气、机票等需求先用 list_bots 发现企业服务，再用 coordinate_bots 委派。写文档和查询自己的空闲时间优先委派给对应私有助手。与同事约饭或开会用 plan_meeting 查询联系人并准备草稿，等本人审核。");
  store.patchBot(me.id, { defaultBot: {}, welcomed: true, mcpServers: [] });
  store.setChiefOfStaff(me.id);
  store.patchBot(docs.id, { mcpServers: [] });
  store.patchBot(calendar.id, { mcpServers: ["personal-calendar"] });
  cfg.mcpServers["personal-calendar"] = {
    command: process.execPath, args: [fileURLToPath(new URL("./personal-calendar.ts", import.meta.url)), dir, me.id], env: {}, bot: calendar.id, enabled: true,
  };
}
writeFileAtomic(file, JSON.stringify(cfg, null, 2), { mode: 0o600 });
console.log(store.bots.map(b => [b.name, b.modelSelection.instanceId]));
