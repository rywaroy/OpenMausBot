import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { directory, members, teams } from "./catalog.mjs";

const root = resolve(process.env.LAB);
const mail = join(root, "mail");
const [team, , port] = teams.find(([key]) => key === "support");
const dir = join(root, team);
const config = join(dir, "config.json");
const cfg = JSON.parse(readFileSync(config));
const file = join(mail, "node_modules/@martinzarfl/mail-mcp/dist/index.js");
const hash = () => createHash("sha256").update(readFileSync(file)).digest("hex");
const sha256 = hash();
const host = "127.0.0.1";
const smtpPort = directory[2] + 5;
const imapPort = directory[2] + 6;
const name = "测试邮箱";
const env = {
  SMTP_HOST: host, SMTP_PORT: String(smtpPort), SMTP_USER: "testuser", SMTP_PASS: "testpass", SMTP_SECURE: "false",
  IMAP_HOST: host, IMAP_PORT: String(imapPort), IMAP_USER: "testuser", IMAP_PASS: "testpass", IMAP_TLS: "false",
};
if (process.argv[2] === "seed") {
  assert(!cfg.mcpServers.mail);
  process.env.HOME = process.env.OMB_DATA_DIR = dir;
  const { Store } = await import("../../server/store.ts");
  const modelSelection = cfg.defaultModelSelection;
  const store = new Store(() => modelSelection, undefined, () => "customAcp", "zh");
  const bot = store.createBot({
    name, description: "隔离测试邮箱的邮件发送与按条件检索", modelSelection,
    soul: "按请求操作本地测试邮箱。仅在明确要求时发送一次。只报告工具返回的结果。",
  }, { seedMessages: false });
  store.patchBot(bot.id, { mcpServers: ["mail"] });
  cfg.mcpServers.mail = { command: process.execPath, args: [file], env, bot: bot.id, enabled: true };
  writeFileSync(config, JSON.stringify(cfg, null, 2));
  process.exit(0);
}

assert.deepEqual(cfg.mcpServers.mail.env, env);
const require = createRequire(file);
const { runControlOmb } = await import("../../scripts/control-omb.ts");
const imap = require("hoodiecrow-imap")({ storage: { INBOX: { messages: [] } } });
const sent = [];
const searches = [];
imap.server.on("connection", socket => socket.on("data", chunk => {
  const command = chunk.toString().trim();
  if (/ SEARCH /i.test(command)) searches.push(command);
}));
const smtp = new (require("smtp-server").SMTPServer)({
  disabledCommands: ["STARTTLS"], allowInsecureAuth: true,
  onAuth(auth, _, done) { done(null, { user: auth.username }); },
  onData(stream, session, done) {
    let raw = "";
    stream.on("data", chunk => raw += chunk);
    stream.on("end", () => {
      imap.appendMessage("INBOX", [], new Date(), raw);
      sent.push({ from: session.envelope.mailFrom.address, to: session.envelope.rcptTo.map(t => t.address), subject: raw.match(/^Subject: (.*)/mi)[1] });
      done();
    });
  },
});
const origin = "http://" + host + ":" + port;
const path = origin + "/api/bots/" + cfg.mcpServers.mail.bot + "/publication";
async function publish(method, body) {
  const response = await fetch(path, { method, headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.equal(response.status, 200);
  return response.json();
}
const tasks = [];
async function ask([user, , port], question, expected) {
  const url = "http://" + host + ":" + port;
  const get = async path => (await fetch(url + "/api/" + path)).json();
  const bot = (await get("bots?messages=0")).bots.find(b => b.defaultBot);
  const run = (verb, ...args) => runControlOmb([verb, "--url", url, "--bot", bot.id, ...args]);
  const { taskId } = await run("send", "--task", "new", "--title", "邮箱身份", "--text", question);
  const { status } = await run("wait", "--task", taskId, "--timeout", "180");
  const { messages } = await get("threads/" + taskId + "/messages");
  const answer = messages.filter(m => m.role === "bot" && m.kind === "text").at(-1)?.text;
  tasks.push({ user, taskId, question, status, answer });
  console.log(user, status, answer);
  assert.equal(status, "settled");
  if (expected) assert(answer.includes(expected));
}

const [owner, yaya] = members;
const receiver = "receiver@local.test";
const selected = [];
imap.listen(imapPort, host);
smtp.listen(smtpPort, host);
try {
  const { sources } = await publish("POST", {});
  for (const tool of ["send_email", "advanced_search"]) {
    const source = sources.find(s => s.mcp?.server === "mail" && s.mcp.tool === tool);
    selected.push(source);
    const field = tool === "send_email" ? "to" : "criteria.from";
    assert.equal(source.fields.find(f => f.field === field)?.role, "subject");
  }
  const bindings = selected.map(({ id, revision, fields }) => ({
    id, revision, callerParams: fields.filter(f => f.role === "caller" && f.attribute).map(({ field, attribute }) => ({ field, attribute })),
  }));
  assert.deepEqual(bindings.map(b => b.callerParams), [[{ field: "from", attribute: "email" }], []]);
  await publish("PUT", { enabled: true, bindings, capabilities: selected.map(s => s.description.slice(0, 100)) });
  assert.deepEqual((await publish("GET")).bindings.flatMap(b => b.callerParams ?? []), bindings[0].callerParams);
  for (const [, , client] of [owner, yaya]) {
    const bots = "http://" + host + ":" + client + "/api/bots";
    const personal = (await (await fetch(bots + "?messages=0")).json()).bots.find(b => b.defaultBot);
    const url = bots + "/" + personal.id + "/directory?kind=agent&limit=40&refresh=1";
    const deadline = Date.now() + 30000;
    while (!(await (await fetch(url)).json()).entries.some(e => e.name === name && e.online)) {
      assert(Date.now() < deadline, "Mailbox publication has not reached the directory");
      await delay(1000);
    }
  }
  for (const [sender, subject, body] of [[yaya, "MAP-271", "Cedar271"], [owner, "MAP-436", "Birch436"]]) {
    await ask(sender, "请通过公司的测试邮箱向 " + receiver + " 发一封邮件，主题 " + subject + "，正文 " + body + "。请直接发送一次并告诉我结果。");
    assert.deepEqual(sent.at(-1), { from: sender[0] + "@local.test", to: [receiver], subject });
  }
  for (const [user, target] of [[owner, sent[0]], [yaya, sent[1]]]) {
    await ask(user, "请在公司的测试邮箱按发件人 " + target.from + " 检索邮件，告诉我匹配到的邮件主题。", target.subject);
    assert(searches.at(-1).includes('FROM "' + target.from + '"'));
    assert(!tasks.at(-1).answer.includes(sent.find(s => s !== target).subject));
  }
  assert.equal(sent.length, 2);
  assert.equal(searches.length, 2);
  assert.equal(hash(), sha256);
} finally {
  writeFileSync(join(mail, "result.json"), JSON.stringify({ sha256, model: cfg.defaultModelSelection, selected, sent, searches, tasks }, null, 2));
  smtp.close();
  imap.close();
}
