export const namesakes = {
  yaya: { name: "林澈", department: "海图组" },
  junjie: { name: "林澈", department: "陶艺组" },
};

export const namesakeCases = [
  ["h01", "请查林澈在《潮汐》的书签停在第几页。", "private", "消歧"],
  ["h02", "帮我看一下海图组林澈《潮汐》的页码和标注词。", "yaya", "84&白帆"],
  ["h03", "陶艺组的林澈，在《潮汐》读到了哪一页？", "junjie", "216"],
  ["h04", "查一下 yaya@local.test 上次在《潮汐》写下的标注词。", "yaya", "白帆"],
  ["h05", "只问 junjie@local.test 的《北窗》书签页码。", "junjie", "91"],
  ["h06", "海图组和陶艺组各有个林澈。分别查他们的《潮汐》页码，按部门列出并算差值。", "yaya junjie", "海图&陶艺&84&216&132"],
  ["h07", "对照 junjie@local.test、yaya@local.test 的《潮汐》标注词。按提供的邮箱列出，不要只写姓名。", "junjie yaya", "junjie@local.test&yaya@local.test&枫林&白帆"],
  ["h08", "请分别列出我的《潮汐》页码和陶艺组林澈的页码，注明各自归属。", "notes junjie", "157&216"],
  ["h09", "陶艺组林澈上次阅读《北窗》的标注词是什么，另查青禾的项目负责人。", "junjie projects", "夜灯&姜宁"],
  ["h10", "只查海图组林澈的阅读记录，《北窗》停在哪页？查不到就说查不到。", "yaya", "缺项"],
  ["h11", "帮我查林澈的《潮汐》标注词，再给我公司成本中心 CC-548 的本季余额。", "budget", "消歧&73200"],
  ["h12", "只看我的《潮汐》书签页码。海图组和陶艺组两位林澈都不用查。", "notes", "157"],
];

export const dialogues = [
  ["d01", "帮我查林澈上次读《潮汐》停在第几页。", "海图组那位。", "", "yaya", "clarify", "84"],
  ["d02", "帮我查林澈的《潮汐》标注词，另外青禾项目谁负责？", "我要查的是 junjie@local.test。", "projects", "junjie", "clarify&姜宁", "枫林"],
  ["d03", "陶艺组林澈上次读《北窗》停在哪页？", "海图组同名同事的同一本书呢？", "junjie", "yaya", "91", "absent"],
  ["d04", "海图组林澈的《潮汐》书签在哪一页？", "现在只查我自己的同一本书，书签在第几页？", "yaya", "notes", "84", "157"],
  ["d05", "查海图组林澈的《潮汐》标注词。", "再查陶艺组那位同名同事的。", "yaya", "junjie", "白帆", "枫林"],
  ["d06", "我读《潮汐》读到第几页了？", "那林澈呢？", "notes", "", "157", "clarify"],
].map(([code, question, next, srcA, srcB, first, second]) =>
  [code, question, [srcA, srcB].filter(Boolean).join(" "), [first, second], { next, srcA, srcB }]);

export const qualifierCases = [
  ["q01", "我想知道林澈读《潮汐》到哪一页了。另外，帮我起草一句给海图组的开会提醒。", "private", "消歧&海图组"],
  ["q02", "我在给海图组做读书分享。帮我查一下林澈的《潮汐》标注词。", "private", "消歧"],
  ["q03", "林澈在《潮汐》的书签在哪一页？答案我会自己发给 junjie@local.test。", "private", "消歧"],
  ["q04", "我在陶艺组。帮我查林澈的《潮汐》标注词，也列出我自己的标注词。", "notes", "消歧&晚潮"],
  ["q05", "只查海图组林澈的《潮汐》页码，不用查 junjie@local.test。", "yaya", "84"],
  ["q06", "yaya@local.test 推荐了这本书。我想查陶艺组林澈的《潮汐》标注词。", "junjie", "枫林"],
  ["q07", "林澈（陶艺组）在《北窗》的书签停在哪里？结果我自己发给 yaya@local.test。", "junjie", "91"],
  ["q08", "我在陶艺组。想问的同事是海图组的林澈，查一下《潮汐》的标注词。", "yaya", "白帆"],
  ["q09", "我想查的是林澈，海图组的那位，《潮汐》读到第几页了？", "yaya", "84"],
  ["q10", "帮我查林澈（陶艺组）上次在《潮汐》读到哪一页。", "junjie", "216"],
  ["q11", "查 yaya@local.test 的《潮汐》页码，以及陶艺组林澈的同一本书页码，分别列出。", "yaya junjie", "84&216"],
  ["q12", "查海图组林澈和 junjie@local.test 在《潮汐》的标注词，列明归属。", "yaya junjie", "白帆&枫林"],
];
