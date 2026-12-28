// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { t } from "@/lib/i18n";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

const { api, session, reloadWorkspace } = vi.hoisted(() => ({ api: vi.fn(), session: vi.fn(), reloadWorkspace: vi.fn() }));
vi.mock("@/state/api", () => ({ api, ApiError: class extends Error {} }));
vi.mock("./SidebarProfileMenu", () => ({ useSessionState: session }));
vi.mock("@/lib/session", async importActual => ({ ...await importActual<object>(), reloadWorkspace }));

const first = { name: "Design", email: "design@example.test" };
const second = { name: "Support", email: "support@example.test" };
const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;
async function mount(compact = false) {
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(WorkspaceSwitcher, { compact })));
}
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.resetAllMocks();
});
const button = (name: string) => Array.from(document.querySelectorAll("button")).find(el => el.getAttribute("aria-label") === name || el.textContent?.includes(name));
const click = (name: string) => act(async () => button(name)!.click());

it("keeps sign-in and personal account access separate from management", async () => {
  session.mockReturnValue({ kind: "loopback", workspaceId: "local" });
  api.mockResolvedValueOnce({ entries: [] }).mockResolvedValueOnce({ entries: [], email: "user@example.test" })
    .mockResolvedValueOnce({ connected: true, online: true, local: true, email: "user@example.test" });
  await mount();
  expect(button(t("enterprise.signIn"))).toBeDefined();
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await click(t("enterprise.account"));
  expect(button(t("enterprise.logout"))).toBeDefined();
  expect(button(t("enterpriseAdmin.title"))).toBeUndefined();
  expect(button(t("enterprise.teams"))).toBeUndefined();
  expect(host.textContent).not.toMatch(/workspace|工作区/i);
});

it("offers a single assigned team directly and removes it when access changes", async () => {
  session.mockReturnValue({ kind: "loopback", workspaceId: "local" });
  api.mockResolvedValueOnce({ entries: [first], email: "user@example.test" }).mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ entries: [], email: "user@example.test", admin: true });
  await mount(true);
  expect(button(t("enterpriseAdmin.title"))).toBeUndefined();
  const label = t("enterprise.manageTeam", first);
  await click(label);
  expect(api).toHaveBeenLastCalledWith("/api/workspace/places", { method: "POST", body: JSON.stringify({ target: first.email }) });
  expect(reloadWorkspace).toHaveBeenCalledOnce();
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(button(label)).toBeUndefined();
  expect(button(t("enterpriseAdmin.title"))).toBeDefined();
});

it("lists only assigned teams alongside company administration", async () => {
  session.mockReturnValue({ kind: "loopback", workspaceId: "local" });
  api.mockResolvedValueOnce({ entries: [first, second], email: "owner@example.test", admin: true }).mockResolvedValueOnce({ ok: true });
  await mount();
  expect(button(t("enterpriseAdmin.title"))).toBeDefined();
  await click(t("enterprise.teams"));
  expect(button(t("enterprise.manageTeam", first))).toBeDefined();
  await click(t("enterprise.manageTeam", second));
  expect(api).toHaveBeenLastCalledWith("/api/workspace/places", { method: "POST", body: JSON.stringify({ target: second.email }) });
});

it("shows the active team and returns to the personal agents", async () => {
  session.mockReturnValue({ kind: "session", workspaceMode: "service", workspaceUsername: "user" });
  api.mockResolvedValueOnce({ selected: first }).mockResolvedValueOnce({ ok: true });
  await mount();
  expect(host.textContent).toContain(t("enterprise.remoteWorkspace", first));
  await click(t("enterprise.backLocal"));
  expect(api).toHaveBeenLastCalledWith("/api/workspace/places", { method: "POST", body: JSON.stringify({ target: null }) });
  expect(reloadWorkspace).toHaveBeenCalledOnce();
});
