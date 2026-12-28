import { useState } from "react";
import { api, ApiError } from "@/state/api";
import { reloadWorkspace } from "@/lib/session";
import { SignOutConfirm } from "./settings/SignOutConfirm";

export function useWorkspaceExit() {
  const [pending, setPending] = useState(false);

  async function leave(cancel = false) {
    try {
      await api("/api/auth/logout" + (cancel ? "?cancel=1" : ""), { method: "POST" });
      reloadWorkspace();
    } catch (error) {
      if (error instanceof ApiError && error.body?.code === "workspace_busy") setPending(true);
      else if (cancel) throw error;
      else location.reload();
    }
  }

  return {
    leave: () => leave(),
    dialog: pending && <SignOutConfirm here="" pendingTasks onClose={() => setPending(false)} onConfirm={() => leave(true)} />,
  };
}
