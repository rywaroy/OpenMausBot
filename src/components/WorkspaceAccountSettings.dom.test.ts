// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { WorkspaceAccountSettings } from "./WorkspaceAccountSettings";

const api = vi.hoisted(() => vi.fn());
vi.mock("@/state/api", () => ({ api, ApiError: class extends Error {} }));
vi.mock("./SettingsPrimitives", () => ({ SettingsGroup: ({ children }: { children: unknown }) => children }));

it("signs in to a directory and retains the bound account on logout", async ({ onTestFinished }) => {
  const origin = "https://team.example.test";
  const email = "owner@example.test";
  const requests: Record<string, string>[] = [];
  api.mockImplementation(async (_, init) => {
    if (!init.body) return { connected: false };
    const body = JSON.parse(init.body);
    requests.push(body);
    if (body.action === "start") return { sent: true };
    return { origin, email, connected: body.action === "verify", online: true };
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(() => { act(() => root.unmount()); host.remove(); });
  await act(async () => root.render(createElement(WorkspaceAccountSettings)));
  const input = (type: string) => host.querySelector<HTMLInputElement>(type)!;
  const enter = (field: string, value: string) => act(() => {
    const el = input(field);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const submit = () => act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  enter("input[type=url]", origin);
  enter("input[type=email]", email);
  await submit();
  enter("input[autocomplete=one-time-code]", "1234 5678");
  await submit();
  expect(requests[1]).toMatchObject({ origin, email, action: "verify", code: "12345678" });
  expect(host.textContent).toContain(email);
  await act(async () => host.querySelector("button")!.click());
  expect(requests.at(-1)?.action).toBe("logout");
  expect(input("input[type=email]").readOnly).toBe(true);
});
