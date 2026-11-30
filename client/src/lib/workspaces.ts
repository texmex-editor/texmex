import { queryOptions } from '@tanstack/react-query';
import { getApiWorkspaces, getApiWorkspacesByWorkspaceId, getApiWorkspacesByWorkspaceIdFolders, type AuthResponse } from '@/client';

export type Workspace = { id: string; name: string; role: 'owner' | 'member' };
export type WorkspaceFolder = { id: string; name: string; parentId: string | null };
export type WorkspaceDocument = { id: string; title: string; entrypoint: string; folderId: string | null };
export type WorkspaceMember = { id: string; displayName: string; email: string | null; role: 'owner' | 'member' };
export type WorkspaceDetails = Workspace & {
  folders: WorkspaceFolder[];
  documents: WorkspaceDocument[];
  members: WorkspaceMember[];
};

export const workspaceScope = (user: AuthResponse) => user.id ?? user.email ?? undefined;

export const workspaceListKey = (account: string | undefined) => ['workspaces', account] as const;
export const workspaceDetailsRootKey = ['workspace'] as const;
export const workspaceDetailsKey = (account: string | undefined) => [...workspaceDetailsRootKey, account] as const;
export const workspaceFolderKey = (account: string | undefined) => ['workspace-folders', account] as const;

export const workspaceListOptions = (account: string | undefined) => queryOptions({
  queryKey: workspaceListKey(account),
  queryFn: async ({ signal }) => (await getApiWorkspaces({ signal, throwOnError: true })).data as Workspace[],
});

export const workspaceDetailsOptions = (account: string | undefined, workspaceId: string) => queryOptions({
  queryKey: [...workspaceDetailsKey(account), workspaceId],
  queryFn: async ({ signal }) => (await getApiWorkspacesByWorkspaceId({ path: { workspaceId }, signal, throwOnError: true })).data as WorkspaceDetails,
});

export const workspaceFolderOptions = (account: string | undefined, workspaceId: string) => queryOptions({
  queryKey: [...workspaceFolderKey(account), workspaceId],
  queryFn: async ({ signal }) => (await getApiWorkspacesByWorkspaceIdFolders({ path: { workspaceId }, signal, throwOnError: true })).data as WorkspaceFolder[],
});

export function toWorkspacePath(workspaceId: string, folderId?: string | null) {
  const path = `/workspaces/${encodeURIComponent(workspaceId)}`;
  return folderId ? `${path}?folder=${encodeURIComponent(folderId)}` : path;
}

export function folderTrail(folders: ReadonlyMap<string, WorkspaceFolder>, folderId?: string | null) {
  const trail: WorkspaceFolder[] = [];
  let current = folderId ? folders.get(folderId) : undefined;
  while (current) {
    trail.push(current);
    current = current.parentId ? folders.get(current.parentId) : undefined;
  }
  return trail.reverse();
}
