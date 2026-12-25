import { execFileSync } from "node:child_process";

const handbook = [
  {
    examples: ["员工手册", "给我一份员工手册", "公司规章制度"],
    answer: "员工手册收录了试用与转正、年假、远程办公和差旅报销制度。可以直接问「出差住宿能报销多少？」",
  },
  {
    examples: ["公司年假有多少天", "入职满一年可以休几天年假？", "我工作了三年，可以休几天？", "年假", "带薪休假怎么算", "休假制度", "公司年假政策"],
    answer: "入职满一年可享 10 天带薪年假，满五年增加至 15 天。请提前 3 个工作日在飞书提交申请，由直属主管审批。\n\n来源｜员工手册 · 第 3.2 条",
  },
  {
    examples: ["出差住宿费的报销标准是多少？", "报销差旅费要准备哪些材料", "北京出差酒店能报多少钱", "报销", "差旅补贴", "差旅报销流程"],
    answer: "北京、上海、深圳的住宿上限为每人每晚 600 元，其他城市为 450 元。返程后 15 天内，在飞书提交发票、住宿清单和出差审批单。\n\n来源｜差旅制度 · 第 4.1 条",
  },
  {
    examples: ["试用期多久", "新员工什么时候转正", "入职流程"],
    answer: "试用期为 3 个月。期满前两周，员工提交工作总结，直属主管安排转正面谈。\n\n来源｜员工手册 · 第 2.1 条",
  },
  {
    examples: ["居家办公怎么申请", "每周能远程办公几天", "公司弹性上班时间"],
    answer: "每周可申请 2 天远程办公，提前一天与主管确认。团队协作时段为 10:00 至 16:00。\n\n来源｜员工手册 · 第 3.4 条",
  },
];

const flights = [
  ["北京", "上海", "MU 5102", "08:30", "10:45", 760],
  ["北京", "上海", "CA 1501", "10:00", "12:20", 680],
  ["北京", "上海", "MU 5118", "16:30", "18:50", 520],
  ["上海", "北京", "CA 1832", "09:20", "11:35", 730],
  ["上海", "北京", "MU 5169", "17:20", "19:40", 610],
  ["上海", "深圳", "ZH 9502", "09:15", "11:45", 620],
  ["深圳", "上海", "CZ 3557", "14:30", "17:00", 780],
  ["北京", "广州", "CZ 3102", "08:20", "11:30", 910],
] as const;

const phrases = [
  ["明天的会议改到下午三点。", "Tomorrow’s meeting has been rescheduled to 3 p.m."],
  ["欢迎加入我们的团队！", "Welcome to the team!"],
  ["你好，世界！", "Hello, world!"],
  ["感谢你的帮助。", "Thank you for your help."],
  ["请查收附件。", "Please find the attachment enclosed."],
  ["期待与你合作。", "I look forward to working with you."],
  ["请在周五之前确认行程。", "Please confirm your itinerary by Friday."],
];

export const services = [
  { name: "员工手册", tool: "handbook", description: "年假、报销与办公制度", sample: "入职满一年可以休几天年假？",
    examples: handbook.flatMap(item => item.examples) },
  { name: "中英翻译", tool: "translate", description: "常用商务短句互译", sample: "翻译成英文：明天的会议改到下午三点。",
    examples: ["翻译", "翻译成英文", "请把通知翻译成英文", "这句话用英语怎么说", "帮我翻译以下内容", "英文怎么说", ...phrases.flat()] },
  { name: "航班查询", tool: "flights", description: "模拟航班时刻与票价", sample: "明天上午北京到上海有哪些航班？",
    examples: ["查机票", "航班", "明天飞广州", "上海到北京的航班", "上海去深圳的飞机", "北京到上海的机票", "明天北京到上海的飞机", "预订机票", "机票", "机票价格", "上海到北京的票价", "上海飞北京"] },
];

export function classify(binary: string, query: string) {
  const subject = query.replace(/^(请问|麻烦|请)?(帮我|给我)?(查询一下|查一下|查查|看看|了解一下|想了解)\s*/, "");
  const samples = services.flatMap((item, index) => [item.sample, ...item.examples].map(text => ({ text, index })));
  const input = JSON.stringify({ query: subject || query, texts: samples.map(s => s.text) });
  const scores = JSON.parse(execFileSync(binary, { input, encoding: "utf8" })) as number[];
  const grams = (s: string) => new Set(Array.from(s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "").matchAll(/(?=(..))/gu), m => m[1]));
  const words = grams(subject);
  const ranking = samples.map(({ text }, i) => {
    const other = grams(text);
    const overlap = [...other].filter(word => words.has(word)).length;
    return scores[i]! + 0.28 * Math.sqrt(2 * overlap / Math.max(1, words.size + other.size));
  });
  const score = Math.max(...ranking);
  const i = ranking.indexOf(score);
  return { ...samples[i]!, score, similarity: scores[i]! };
}

export function lookup(tool: string, query: string, matched: string) {
  if (tool === "handbook") {
    const policy = handbook.find(row => row.examples.includes(matched));
    return policy?.answer ?? "手册里没有查到相应条款。可以查询年假、差旅报销、转正或远程办公。";
  }
  if (tool === "translate") {
    const normalize = (s: string) => s.toLowerCase().replace(/[\s，。！？,.!?’']/g, "");
    for (const [zh, en] of phrases) {
      if (normalize(query).includes(normalize(zh))) return en;
      if (normalize(query).includes(normalize(en))) return zh;
    }
    return "演示短语库暂未收录这句话。可以试试「欢迎加入我们的团队！」或「请查收附件。」";
  }
  const route = query.match(/北京|上海|广州|深圳/g) ?? [];
  const rows = flights.filter(([from, to, , time]) =>
    (route.length === 2 ? route[0] === from && route[1] === to : route.length === 1 && route[0] === to)
    && (!/上午|早上|明早|清晨|早班/.test(query) || time < "12") && (!/下午|傍晚/.test(query) || time >= "12"));
  if (!rows.length) return "模拟时刻表里没有匹配的航班。可以查询北京至上海、上海至深圳的往返航班，或北京至广州的单程航班。";
  return rows.map(([from, to, no, start, end, price]) => from + " → " + to + "　" + no + "\n" + start + " – " + end + "　¥" + price).join("\n\n") + "\n\n来源｜模拟时刻表 · 每日直飞";
}
