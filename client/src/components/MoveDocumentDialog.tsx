import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { patchApiDocumentsByIdLocation, type AuthResponse } from '@/client';
import {
  getApiDocumentsByDocumentIdCollaboratorsQueryKey, getApiDocumentsByIdOptions, getApiDocumentsQueryKey,
} from '@/client/@tanstack/react-query.gen';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { folderTrail, workspaceDetailsKey, workspaceFolderOptions, workspaceListOptions, workspaceScope } from '@/lib/workspaces';
import { getApiErrorMessage } from '@/utils/apiError';

export type DocumentToMove = { id: string; title: string };

export function MoveDocumentDialog({
  document, user, close,
}: {
  document: DocumentToMove;
  user: AuthResponse;
  close: () => void;
}) {
  const account = workspaceScope(user);
  const queryClient = useQueryClient();
  const documentOptions = getApiDocumentsByIdOptions({ path: { id: document.id } });
  const source = useQuery(documentOptions);
  const workspaces = useQuery(workspaceListOptions(account));
  const [destination, setDestination] = useState<{ workspaceId: string; folderId: string }>();
  const sourceWorkspaceId = source.data?.workspaceId ?? '';
  const sourceFolderId = source.data?.workspaceFolderId ?? '';
  const workspaceId = destination?.workspaceId ?? sourceWorkspaceId;
  const folderId = destination?.folderId ?? sourceFolderId;
  const canChangeWorkspace = source.data?.role === 'owner';
  const destinations = (workspaces.data ?? []).filter(workspace => canChangeWorkspace || workspace.id === sourceWorkspaceId);
  const selectedWorkspace = destinations.find(workspace => workspace.id === workspaceId);
  const folders = useQuery({ ...workspaceFolderOptions(account, workspaceId), enabled: Boolean(selectedWorkspace) });
  const folderById = new Map((folders.data ?? []).map(folder => [folder.id, folder]));
  const canSubmit = Boolean(selectedWorkspace) && source.isSuccess && folders.isSuccess &&
    (!folderId || folderById.has(folderId)) && (workspaceId !== sourceWorkspaceId || folderId !== sourceFolderId);

  const move = useMutation({
    mutationFn: () => patchApiDocumentsByIdLocation({
      path: { id: document.id }, body: { workspaceId, folderId: folderId || null }, throwOnError: true,
    }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getApiDocumentsQueryKey() }),
        queryClient.invalidateQueries({ queryKey: documentOptions.queryKey }),
        queryClient.invalidateQueries({ queryKey: workspaceDetailsKey(account) }),
        queryClient.invalidateQueries({
          queryKey: getApiDocumentsByDocumentIdCollaboratorsQueryKey({ path: { documentId: document.id } }),
        }),
      ]);
      toast.success('Document moved.');
      close();
    },
  });

  const selectClass = 'h-9 rounded-md border border-input bg-background px-3 text-sm';

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !move.isPending) close(); }}>
      <DialogContent showCloseButton={!move.isPending}>
        <DialogHeader>
          <DialogTitle>Move document</DialogTitle>
          <DialogDescription>Choose a destination for “{document.title}”.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(event) => {
          event.preventDefault();
          if (canSubmit && !move.isPending) move.mutate();
        }}>
          {(source.isPending || workspaces.isPending) && <p role="status" className="text-sm text-muted-foreground">Loading destinations…</p>}
          {(source.isError || workspaces.isError) && <p role="alert" className="text-sm text-destructive">
            {getApiErrorMessage(source.error ?? workspaces.error) ?? 'Could not load destinations.'}
          </p>}
          {source.isSuccess && workspaces.isSuccess && (
            destinations.length ? (
              <label className="grid gap-1.5 text-sm font-medium">
                Destination workspace
                <select className={selectClass} value={workspaceId} disabled={move.isPending || !canChangeWorkspace}
                  onChange={(event) => setDestination({ workspaceId: event.target.value, folderId: '' })}>
                  <option value="" disabled>Select a workspace</option>
                  {destinations.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
                </select>
              </label>
            ) : <p className="text-sm text-muted-foreground">No workspaces are available.</p>
          )}
          {selectedWorkspace && (
            <label className="grid gap-1.5 text-sm font-medium">
              Destination folder
              <select className={selectClass} value={folderId} disabled={move.isPending || !folders.isSuccess}
                onChange={(event) => setDestination({ workspaceId, folderId: event.target.value })}>
                <option value="">Workspace root</option>
                {(folders.data ?? []).map(folder => (
                  <option key={folder.id} value={folder.id}>
                    {folderTrail(folderById, folder.id).map(item => item.name).join(' / ')}
                  </option>
                ))}
              </select>
            </label>
          )}
          {selectedWorkspace && folders.isPending && <p role="status" className="text-sm text-muted-foreground">Loading folders…</p>}
          {selectedWorkspace && folders.isError && <p role="alert" className="text-sm text-destructive">Could not load folders.</p>}
          {selectedWorkspace && workspaceId !== sourceWorkspaceId && (
            <p className="text-sm text-muted-foreground">The destination workspace owner will manage this document, and its members will be able to edit it.</p>
          )}
          {move.isError && <p role="alert" className="text-sm text-destructive">
            {getApiErrorMessage(move.error) ?? 'Could not move the document.'}
          </p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={move.isPending} onClick={close}>Cancel</Button>
            <Button type="submit" disabled={!canSubmit || move.isPending}>{move.isPending ? 'Moving…' : 'Move document'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
