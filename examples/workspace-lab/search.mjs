import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { agents, runner } from "./catalog.mjs";

const probes = {
  reports: ["项目日报怎么提交", "项目今天做完了多少，卡在什么地方"],
  calendar: ["下周的公司活动安排", "新人开放日将在几时举行"],
  rooms: ["会议室座位数和视频设备", "哪个厅能开四十个人的会"],
  projects: ["项目负责人和代号", "想知道手里的项目归谁管"],
  glossary: ["品牌的英文译法", "对外宣传时产品名称如何用英语表达"],
  training: ["学习课程报名和学分", "内部培训还有多久截止"],
  release: ["客户端最新版本", "上次软件升级修复了哪些毛病"],
  assets: ["园区设备的资产编号", "怎么找到门禁读卡器的固定资产编码"],
  maintenance: ["设备维保班组", "知道机器编号，想找负责修理它的队伍"],
  bus: ["早晚通勤发车时间", "下班后去哪里搭公司的接送车"],
  canteen: ["员工午餐菜单", "中午去几号窗口打饭，有什么菜"],
  parking: ["访客停车收费", "客户开车来能免费停多久"],
  parcel: ["园区快递取件地点", "寄给我的包裹到哪里拿"],
  supply: ["办公耗材库存", "公司白板笔每人能领多少支"],
  finance: ["海外住宿报销标准", "下个月去日本出差，住宿能报销多少钱"],
  hr: ["员工假期天数", "结婚能请几天带薪假"],
  helpdesk: ["报修电话和值班人", "维修组今天谁当班，打哪个分机"],
  purchase: ["采购审批和询价", "买一批新设备要谁签字"],
  budget: ["季度剩余预算", "这个季度经费还剩多少可花"],
  it: ["公司 VPN 连接失败", "远程连不上内网如何报障"],
};
const url = "http://127.0.0.1:" + runner[2] + "/api/bots";
const { bots } = await (await fetch(url + "?messages=0")).json();
const base = url + "/" + bots.find(b => b.defaultBot).id + "/directory?";
const rows = [];
for (const [, id, name] of agents) {
  for (const [kind, query] of [name, ...probes[id]].entries()) {
    const start = performance.now();
    const res = await fetch(base + new URLSearchParams({ query, kind: "published", limit: "6" }));
    const { entries, semantic } = await res.json();
    const ms = Math.round(performance.now() - start);
    const rank = entries.findIndex(e => e.name === name) + 1;
    const hits = entries.map(e => ({ name: e.name, match: e.match, similarity: e.similarity }));
    rows.push({ kind, name, query, rank, ms, semantic, hits });
    if (rank !== 1) console.log(name, query, rank, hits.map(h => h.name));
  }
}
writeFileSync(join(process.env.LAB, process.argv[2] ?? "search.json"), JSON.stringify(rows, null, 2));
