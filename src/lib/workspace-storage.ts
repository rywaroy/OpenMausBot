let workspaceId: string | undefined;

export function setWorkspaceStorage(id?: string) {
  workspaceId = id;
}

export function workspaceStorageKey(key: string) {
  return workspaceId ? key + ":" + workspaceId : key;
}
