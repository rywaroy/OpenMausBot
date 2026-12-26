import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agents, local, favorites } from "./catalog.mjs";
import { cases, followups, expanded } from "./cases.mjs";
import { regression } from "./regression.mjs";

const questions = [...cases, ...followups, ...expanded, ...regression].map(([code, question, expected, criterion]) =>
  ({ code, question, expected, criterion }));
if (questions.some(q => !q.criterion) || new Set(questions.map(q => q.code)).size !== 300 || new Set(questions.map(q => q.question)).size !== 300) {
  throw Error("The regression set must contain 300 distinct cases.");
}
const capabilities = JSON.parse(readFileSync(process.env.LAB_DESCRIPTIONS));
writeFileSync(join(process.env.LAB, "samples.json"), JSON.stringify({ cases: questions, agents, local, favorites, capabilities }, null, 2));
