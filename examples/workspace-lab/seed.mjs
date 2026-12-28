import { join, resolve } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { Store } from "../../server/store.ts";
import { installSkill, setSkillEnabled } from "../../server/skills.ts";
import { agents, local, runner } from "./catalog.mjs";
import { books, reader, reading } from "./member-cases.mjs";
const dir = process.env.OMB_DATA_DIR;
const [key, owner] = process.argv.slice(2);
const file = join(dir, "config.json");
const cfg = JSON.parse(readFileSync(file));
const modelSelection = cfg.defaultModelSelection;
const store = new Store(() => modelSelection, undefined, () => "customAcp", "zh");
const name = owner + "的个人 Agent";
const collaboration = ["native:*", ...["list_bots", "assignment_status", "coordinate_bots", "search_directory", "use_capability"].map(tool => "mcp:agents:" + tool)];
const me = store.createBot({
  name, modelSelection, description: "个人工作助理",
  soul: "普通对话直接回答。先使用自身能力，专属资料优先找本地同事，其次常用协作者，再检索公开能力。根据资料准确简洁地回答，缺信息就说明。仅在明确要求时写入。",
  toolScope: { allow: collaboration },
}, { seedMessages: false });
store.patchBot(me.id, { defaultBot: {}, welcomed: true, mcpServers: [] });
store.setChiefOfStaff(me.id);
const sources = [...agents, local];
const member = process.argv.includes("--members") && books[key];
if (member) sources.push([key, "notes", reader, reading, member]);
for (const [workspace, id, name, description, records] of sources) {
  if (workspace !== key) continue;
  const bot = store.createBot({
    ...(workspace === runner[0] ? { toolScope: { allow: [...collaboration, "mcp:" + id + ":*"] } } : {}),
    name, description, modelSelection, soul: member ? "只依据本人已分享的记录提供被请求的字段，缺项就说明本次未查到。" : "根据本职资料提供确切数据，按需要查找协作者。只返回相关结果。",
  }, { seedMessages: false });
  const path = join(dir, id + ".txt");
  writeFileSync(path, records.join("\n") + "\n");
  store.patchBot(bot.id, { mcpServers: [id] });
  cfg.mcpServers[id] = { command: process.execPath, args: [resolve("examples/workspace-lab/records.mjs"), id, path, "--identity"],
    env: {}, bot: bot.id, enabled: true };
  const content = [
    "---", "name: " + (member ? "reading-progress" : id + "-records"), "description: " + description, "---", "",
    member ? "使用 read_records 查本人已分享的读书进度，只提供与所问书名和字段对应的事实。" :
    "使用 read_records 获取最新资料。查询时只引用匹配的原文数据，保留数值、单位和代码。若本职范围内无记录，明确说明。只有用户明确要求新增记录且工具可用时，才用 append_record 写入一次，按结果回复。",
  ].join("\n");
  const skill = installSkill(bot.id, "local", [{ path: "SKILL.md", content }]);
  if (skill.error) throw Error(skill.error);
  setSkillEnabled(bot.id, skill.name, true);
}
writeFileSync(file, JSON.stringify(cfg, null, 2));
