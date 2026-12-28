// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CapabilitySharing } from "./CapabilitySharing";

vi.mock("@/state/store-select", () => ({ useStoreSelector: () => false }));
vi.mock("../CapabilityDirectory", () => ({ Collaborators: () => null }));
const api = vi.hoisted(() => vi.fn());
vi.mock("@/state/api", () => ({ api }));

it("requires owner confirmation, restores saved bindings and lets the owner clear a suggestion", async ({ onTestFinished }) => {
  const source = {
    id: "lookup", revision: "v1", name: "Lookup", description: "Read records", suggested: [],
    mcp: { server: "archive", tool: "lookup" }, fields: [
      { field: "requester", role: "caller", attribute: "email" }, { field: "subject", role: "subject" },
    ],
  };
  let saved = { enabled: false, capabilities: [], bindings: [] };
  api.mockImplementation(async (_, init) => {
    if (init.method === "POST") return { sources: [source], unavailable: [] };
    if (init.method === "PUT") saved = JSON.parse(init.body);
    return saved;
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  onTestFinished(() => act(() => root.unmount()));
  const open = (key: string) => act(async () => root.render(createElement(CapabilitySharing, { key, botId: "reader" })));
  const click = (selector: string) => act(async () => host.querySelector<HTMLElement>(selector)!.click());
  const values = () => Array.from(host.querySelectorAll("select"), select => select.value);
  await open("new");
  await click('input[type="checkbox"]');
  expect(values()).toEqual(["", ""]);
  await click("details button");
  expect(values()).toEqual(["email", ""]);
  await click(".ui-button-primary");
  expect(saved.bindings).toEqual([{ id: "lookup", revision: "v1", callerParams: [{ field: "requester", attribute: "email" }] }]);
  await open("saved");
  expect(values()).toEqual(["email", ""]);
  const select = host.querySelector("select")!;
  act(() => {
    select.value = "";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await click(".ui-button-primary");
  await open("cleared");
  expect(values()).toEqual(["", ""]);
});
