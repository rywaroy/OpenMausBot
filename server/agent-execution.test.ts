import { expect, it } from "vitest";
import { previewAgentDecision, resolveAgentDecision } from "./agent-execution.ts";

it("streams answer text and source-backed passages while withholding tool decisions", () => {
  expect(previewAgentDecision('{"action":"tool","index":0,"args":{"answer":"private', [])).toBe("");
  expect(previewAgentDecision('{"action":"ask","id":"abc","question":"private', [])).toBe("");
  expect(previewAgentDecision('```json\n{"action":"answer","answer":"Hello\\nworld\\u4', [])).toBe("Hello\nworld");
  expect(previewAgentDecision('{"action":"quote","excerpts":["floor 7","floor 3","room', ["floor 3 room 2"])).toBe("floor 3\nroom");
});

it("keeps only excerpts present in this owner's lookup", () => {
  const source = "Workshop C moved to floor 3.";
  const text = JSON.stringify({ action: "quote", excerpts: ["floor 7", "floor 3"], missing: ["room"] });
  expect(resolveAgentDecision(text, [source], "host")).toEqual({
    action: "reply", result: { reply: "floor 3", excerpts: ["floor 3"], missing: ["room"] },
  });
  const other = resolveAgentDecision(text, ["Workshop C moved to floor 5."], "host");
  expect(other).toMatchObject({ action: "reply", result: { reply: expect.stringContaining("unverified") } });
});

it("preserves an authorized transformation of the input", () => {
  const text = JSON.stringify({ action: "answer", answer: "Bonjour" });
  expect(resolveAgentDecision(text, ["Hello"], "host")).toMatchObject({ action: "reply", result: { reply: "Bonjour" } });
});

it("reports a search miss without echoing the claim or any other record", () => {
  const text = '{"action":"no_match"}';
  expect(resolveAgentDecision(text, [], "host")).toMatchObject({ result: { reply: expect.stringContaining("unverified") } });
  const response = resolveAgentDecision(text, ["Reserved on Monday."], "host");
  expect(response).toEqual({ action: "reply", result: { reply: "This lookup returned no match." } });
});

it("reports an empty lookup as unverified without exposing adjacent values", () => {
  const text = JSON.stringify({ action: "quote", excerpts: [] });
  const response = resolveAgentDecision(text, ["Reserved on Monday."], "host");
  expect(response).toMatchObject({ action: "reply", result: { reply: expect.stringContaining("unverified") } });
  expect(response).not.toHaveProperty("result.excerpts");
});

it("includes every verified field in the reply when the citation list is full", () => {
  const records = ["A due Friday, count 3, pickup: east", "B due Saturday, count 2, pickup: west"];
  const fields = ["A", "due Friday", "pickup: east", "B", "due Saturday", "pickup: west"];
  const text = JSON.stringify({ action: "quote", excerpts: [...fields, "pickup: south"] });
  expect(resolveAgentDecision(text, records, "host")).toMatchObject({
    action: "reply", result: { reply: fields.join("\n"), excerpts: fields.slice(0, 5) },
  });
});
