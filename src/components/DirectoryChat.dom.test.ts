// @vitest-environment happy-dom
import { act, createElement, useReducer } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { BotEditorStore, initialState, reducer, type Bot, type ConfigStatus } from "@/state/store";
import { publishLiveFrame } from "@/lib/live-events";
import type { DirectoryTurn } from "../../shared/company-directory";
import { api } from "@/state/api";
import { CapabilityDirectory } from "./CapabilityDirectory";
import { DirectoryChat, SavedAgentsProvider } from "./DirectoryChat";

vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => true }));
vi.mock("@/state/api", async original => ({ ...await original<typeof import("@/state/api")>(), api: vi.fn() }));

const personal: Bot = {
  id: "local", threadId: "main", defaultBot: {}, name: "Assistant", title: "", description: "",
  notifications: true, color: "green", unread: false, modelSelection: { instanceId: "fake", model: "test" }, messages: [],
};
function Workspace() {
  const [state, dispatch] = useReducer(reducer, { ...initialState, bots: [personal], selectedId: personal.id, config: { companyDirectory: true } as ConfigStatus });
  return createElement(BotEditorStore, {
    value: { state, dispatch, flushBotPatches: vi.fn(), refreshInstances: vi.fn(), refreshModels: vi.fn() },
    children: createElement(SavedAgentsProvider, { children: [
      createElement(CapabilityDirectory, { key: "directory", personal, compact: false, query: "", noMatch: false }),
      state.activeView === "directory-chat" && state.directoryChat && createElement(DirectoryChat, { key: state.directoryChat.threadId, ...state.directoryChat }),
    ] }),
  });
}

it("opens a saved agent from the sidebar, sends a follow-up and starts a blank chat", async ({ onTestFinished }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  const target = "remote-workspace-guide";
  const path = "/api/directory/chats";
  const threadId = crypto.randomUUID();
  const turns: DirectoryTurn[] = [{ id: 1, at: 1, message: "First question", reply: "First answer" }];
  const sent: object[] = [];
  vi.mocked(api).mockImplementation(async (url, init) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      sent.push(body);
      turns.push({ id: 2, at: 2, message: body.message, reply: null });
      publishLiveFrame({ kind: "directory.chat" });
      return { id: 2 };
    }
    if (url === path) return [{ id: target, name: "Guide", workspace: "Ada", threads: [{ threadId, title: "First question", lastId: turns.length, status: turns.at(-1)?.reply ? "done" : "working" }] }];
    if (url === path + "?" + new URLSearchParams({ target, threadId })) return [...turns];
    throw new Error(url);
  });
  await act(async () => root.render(createElement(Workspace)));
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Guide · Ada"]')!.click());
  expect(host.querySelector("main")?.textContent).toContain("First answer");
  const field = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Follow-up");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  expect(sent).toEqual([{ action: "send", target, threadId, message: "Follow-up" }]);
  const requests = vi.mocked(api).mock.calls.length;
  await act(async () => publishLiveFrame({ kind: "directory.chat", update: { target, threadId, id: 2, offset: 0, delta: "Second" } }));
  expect(host.querySelector("main")?.textContent).toContain("Second");
  expect(host.querySelector("main")?.textContent).not.toContain("Second answer");
  await act(async () => publishLiveFrame({ kind: "directory.chat", update: { target, threadId, id: 2, offset: 6, delta: " answer" } }));
  expect(host.querySelector("main")?.textContent).toContain("Second answer");
  expect(vi.mocked(api).mock.calls.length).toBe(requests);
  turns[1] = { ...turns[1], reply: "Second answer" };
  await act(async () => publishLiveFrame({ kind: "directory.chat" }));
  expect(host.querySelector("main")?.textContent).toContain("Second answer");
  await act(async () => host.querySelector<HTMLButtonElement>("main header button[title]")!.click());
  expect(host.querySelector('[role="log"]')?.textContent).not.toContain("Second answer");
  expect(host.querySelector("textarea")?.value).toBe("");
});
