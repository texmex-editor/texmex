import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Building2, ChevronRight, Ellipsis, FilePlus, FileText, Folder, FolderPlus, LayoutTemplate, Plus, Users } from 'lucide-react';
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  deleteApiDocumentsById, deleteApiWorkspacesByWorkspaceId, deleteApiWorkspacesByWorkspaceIdFoldersByFolderId,
  deleteApiWorkspacesByWorkspaceIdMembersByUserId, patchApiWorkspacesByWorkspaceId,
  patchApiWorkspacesByWorkspaceIdDocumentsByDocumentIdLocation, patchApiWorkspacesByWorkspaceIdFoldersByFolderId,
  postApiWorkspaces, postApiWorkspacesByWorkspaceIdFolders, postApiWorkspacesByWorkspaceIdMembers, type AuthResponse,
} from '@/client';
import { getApiDocumentsByIdQueryKey, getApiDocumentsQueryKey } from '@/client/@tanstack/react-query.gen';
import { NewDocumentDialog } from '@/components/NewDocumentDialog';
import { TemplateLibrary } from '@/components/TemplateLibrary';
import { Toolbar } from '@/components/Toolbar';
import { WorkspaceActionDialog, type WorkspaceAction } from '@/components/WorkspaceActionDialog';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  folderTrail, toWorkspacePath, workspaceDetailsKey, workspaceDetailsOptions, workspaceFolderKey,
  workspaceListKey, workspaceListOptions, workspaceScope, type WorkspaceDocument, type WorkspaceFolder,
} from '@/lib/workspaces';
import { getApiErrorMessage } from '@/utils/apiError';
import { toEditorPath } from '@/utils/documentRouting';

type WorkspacesPageProps = {
  user: AuthResponse | null;
  isSessionLoading: boolean;
  onLogout: () => Promise<void>;
  onUserUpdated: (user: AuthResponse) => void;
};

export default function WorkspacesPage({ user, isSessionLoading, onLogout, onUserUpdated }: WorkspacesPageProps) {
  const { workspaceId } = useParams();
  const location = useLocation();

  if (isSessionLoading) return <p className="p-6 text-muted-foreground">Checking session…</p>;
  if (!user) return <Navigate replace to={`/?returnTo=${encodeURIComponent(location.pathname + location.search)}`} />;

  return (
    <div className="min-h-screen bg-background text-foreground">
      <Toolbar docId="" status="" statusClass="" user={user} onLogout={onLogout} onUserUpdated={onUserUpdated} />
      <main className="mx-auto max-w-5xl space-y-6 px-4 py-6 sm:px-6 sm:py-9">
        <Button variant="ghost" asChild>
          <Link to={workspaceId ? '/workspaces' : '/'}><ArrowLeft />{workspaceId ? 'All workspaces' : 'Home'}</Link>
        </Button>
        {workspaceId
          ? <WorkspaceContent key={workspaceId} user={user} workspaceId={workspaceId} />
          : <WorkspaceDirectory user={user} />}
      </main>
    </div>
  );
}

function WorkspaceDirectory({ user }: { user: AuthResponse }) {
  const account = workspaceScope(user);
  const workspaces = useQuery(workspaceListOptions(account));
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-3xl font-semibold tracking-tight">Workspaces</h2>
        <Button onClick={() => setCreating(true)}><Plus /> New workspace</Button>
      </div>
      {workspaces.isPending && <p className="text-sm text-muted-foreground">Loading workspaces…</p>}
      {workspaces.isError && <p role="alert" className="text-sm text-destructive">Could not load workspaces.</p>}
      {workspaces.isSuccess && (
        workspaces.data.length ? (
          <ul className="divide-y rounded-xl border bg-card">
            {workspaces.data.map(workspace => (
              <li key={workspace.id}>
                <Link to={toWorkspacePath(workspace.id)} className="flex items-center gap-3 rounded-lg p-4 hover:bg-muted/60">
                  <Building2 className="size-5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate font-medium">{workspace.name}</span>
                  <span className="text-sm text-muted-foreground">{workspace.role === 'owner' ? 'Owner' : 'Member'}</span>
                  <ChevronRight className="size-4 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
        ) : <p className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">You don’t belong to any workspaces yet.</p>
      )}
      {creating && <WorkspaceActionDialog close={() => setCreating(false)} action={{
        title: 'New workspace', submitLabel: 'Create workspace', input: { label: 'Workspace name', maxLength: 100 },
        run: async (name) => {
          const { data: workspace } = await postApiWorkspaces({ body: { name }, throwOnError: true });
          if (!workspace.id) throw new Error('Workspace was created, but no workspace ID was returned.');
          await queryClient.invalidateQueries({ queryKey: workspaceListKey(account) });
          navigate(toWorkspacePath(workspace.id));
        },
      }} />}
    </>
  );
}

function WorkspaceContent({ user, workspaceId }: { user: AuthResponse; workspaceId: string }) {
  const account = workspaceScope(user);
  const workspaceQuery = useQuery({ ...workspaceDetailsOptions(account, workspaceId), refetchInterval: 10000 });
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const [action, setAction] = useState<WorkspaceAction | null>(null);
  const [creatingDocument, setCreatingDocument] = useState(false);
  const workspace = workspaceQuery.data;

  if (workspaceQuery.isError) return <p role="alert" className="text-sm text-destructive">
    {getApiErrorMessage(workspaceQuery.error) ?? 'Could not load the workspace.'}
  </p>;
  if (!workspace) return <p className="text-sm text-muted-foreground">Loading workspace…</p>;

  const folderById = new Map(workspace.folders.map(folder => [folder.id, folder]));
  const trail = folderTrail(folderById, search.get('folder'));
  const folderId = trail.at(-1)?.id ?? null;
  const folders = workspace.folders.filter(folder => folder.parentId === folderId);
  const documents = workspace.documents.filter(document => document.folderId === folderId);

  async function refreshWorkspace() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: [...workspaceDetailsKey(account), workspaceId] }),
      queryClient.invalidateQueries({ queryKey: [...workspaceFolderKey(account), workspaceId] }),
      queryClient.invalidateQueries({ queryKey: getApiDocumentsQueryKey() }),
    ]);
  }

  function renameFolder(folder: WorkspaceFolder) {
    setAction({
      title: 'Rename folder', submitLabel: 'Save name', input: { label: 'Folder name', initialValue: folder.name, maxLength: 100 },
      run: async (name) => {
        await patchApiWorkspacesByWorkspaceIdFoldersByFolderId({
          path: { workspaceId, folderId: folder.id }, body: { name }, throwOnError: true,
        });
        await refreshWorkspace();
      },
    });
  }

  function moveDocument(document: WorkspaceDocument) {
    setAction({
      title: 'Move document', submitLabel: 'Move document',
      select: { label: 'Destination folder', initialValue: document.folderId ?? '', options: [
        { value: '', label: 'Workspace root' },
        ...Array.from(folderById.values(), folder => ({
          value: folder.id, label: folderTrail(folderById, folder.id).map(item => item.name).join(' / '),
        })),
      ] },
      run: async (destination) => {
        await patchApiWorkspacesByWorkspaceIdDocumentsByDocumentIdLocation({
          path: { workspaceId, documentId: document.id }, body: { folderId: destination || null }, throwOnError: true,
        });
        await Promise.all([
          refreshWorkspace(),
          queryClient.invalidateQueries({ queryKey: getApiDocumentsByIdQueryKey({ path: { id: document.id } }) }),
        ]);
      },
    });
  }

  function deleteItem(title: string, name: string, remove: () => Promise<unknown>) {
    setAction({
      title, submitLabel: title, description: `Delete “${name}” from this workspace?`, destructive: true,
      run: async () => { await remove(); await refreshWorkspace(); },
    });
  }

  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <h2 className="min-w-0 break-words text-3xl font-semibold tracking-tight">{workspace.name}</h2>
        {workspace.role === 'owner' && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="outline">Manage workspace <Ellipsis /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => setAction({
                title: 'Rename workspace', submitLabel: 'Save name', input: { label: 'Workspace name', initialValue: workspace.name, maxLength: 100 },
                run: async (name) => {
                  await patchApiWorkspacesByWorkspaceId({ path: { workspaceId }, body: { name }, throwOnError: true });
                  await Promise.all([refreshWorkspace(), queryClient.invalidateQueries({ queryKey: workspaceListKey(account) })]);
                },
              })}>Rename workspace</DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onSelect={() => setAction({
                title: 'Delete workspace', submitLabel: 'Delete workspace', destructive: true,
                description: `Delete “${workspace.name}” and remove everyone’s membership? The workspace must be empty.`,
                run: async () => {
                  await deleteApiWorkspacesByWorkspaceId({ path: { workspaceId }, throwOnError: true });
                  navigate('/workspaces');
                  await queryClient.invalidateQueries({ queryKey: workspaceListKey(account) });
                },
              })}>Delete workspace</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <Tabs defaultValue="documents">
        <TabsList>
          <TabsTrigger value="documents"><FileText /> Documents</TabsTrigger>
          <TabsTrigger value="templates"><LayoutTemplate /> Templates</TabsTrigger>
          <TabsTrigger value="members"><Users /> Members</TabsTrigger>
        </TabsList>

        <TabsContent value="documents" className="space-y-4 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <nav aria-label="Workspace folders" className="flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground">
              {folderId ? <Link className="hover:underline" to={toWorkspacePath(workspace.id)}>Workspace root</Link> : <span aria-current="page">Workspace root</span>}
              {trail.map(folder => (
                <span className="inline-flex items-center gap-1.5" key={folder.id}>
                  <ChevronRight className="size-3.5 shrink-0" />
                  {folder.id === folderId ? <span aria-current="page" className="font-medium text-foreground">{folder.name}</span>
                    : <Link className="hover:underline" to={toWorkspacePath(workspace.id, folder.id)}>{folder.name}</Link>}
                </span>
              ))}
            </nav>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => setAction({
                title: 'New folder', submitLabel: 'Create folder', input: { label: 'Folder name', maxLength: 100 },
                run: async (name) => {
                  await postApiWorkspacesByWorkspaceIdFolders({ path: { workspaceId }, body: { name, parentId: folderId }, throwOnError: true });
                  await refreshWorkspace();
                },
              })}><FolderPlus /> New folder</Button>
              <Button onClick={() => setCreatingDocument(true)}><FilePlus /> New document</Button>
            </div>
          </div>

          <ul className="divide-y rounded-xl border bg-card">
            {!folders.length && !documents.length && <li className="p-6 text-sm text-muted-foreground">This folder is empty.</li>}
            {folders.map(folder => (
              <li key={folder.id} className="flex items-center gap-2 px-3 py-1">
                <Link to={toWorkspacePath(workspace.id, folder.id)} className="flex min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-3 hover:bg-muted/60">
                  <Folder className="size-5 shrink-0 text-muted-foreground" /><span className="truncate font-medium">{folder.name}</span>
                </Link>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label={`Actions for folder ${folder.name}`}><Ellipsis /></Button></DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => renameFolder(folder)}>Rename folder</DropdownMenuItem>
                    <DropdownMenuItem variant="destructive" onSelect={() => deleteItem('Delete folder', folder.name,
                      () => deleteApiWorkspacesByWorkspaceIdFoldersByFolderId({ path: { workspaceId, folderId: folder.id }, throwOnError: true }))}>Delete folder</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </li>
            ))}
            {documents.map(document => (
              <li key={document.id} className="flex items-center gap-2 px-3 py-1">
                <Link to={toEditorPath(document.id, document.entrypoint)} className="flex min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-3 hover:bg-muted/60">
                  <FileText className="size-5 shrink-0 text-muted-foreground" /><span className="truncate font-medium">{document.title}</span>
                </Link>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label={`Actions for document ${document.title}`}><Ellipsis /></Button></DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => moveDocument(document)}>Move document</DropdownMenuItem>
                    <DropdownMenuItem variant="destructive" onSelect={() => deleteItem('Delete document', document.title,
                      () => deleteApiDocumentsById({ path: { id: document.id }, throwOnError: true }))}>Delete document</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </li>
            ))}
          </ul>
        </TabsContent>

        <TabsContent value="templates" className="pt-3">
          <TemplateLibrary user={user} workspaceId={workspaceId} />
        </TabsContent>

        <TabsContent value="members" className="space-y-4 pt-3">
          {workspace.role === 'owner' && (
            <Button onClick={() => setAction({
              title: 'Add member', submitLabel: 'Add member', description: 'Enter the email address of an existing TexMex account.',
              input: { label: 'Email address', type: 'email', maxLength: 255 },
              run: async (email) => {
                await postApiWorkspacesByWorkspaceIdMembers({ path: { workspaceId }, body: { email }, throwOnError: true });
                await refreshWorkspace();
              },
            })}><Plus /> Add member</Button>
          )}
          <ul className="divide-y rounded-xl border bg-card">
            {workspace.members.map(member => (
              <li key={member.id} className="flex flex-wrap items-center gap-3 p-4">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{member.displayName}</p>
                  {member.email && <p className="truncate text-sm text-muted-foreground">{member.email}</p>}
                </div>
                <span className="text-sm text-muted-foreground">{member.role === 'owner' ? 'Owner' : 'Member'}</span>
                {workspace.role === 'owner' && member.role === 'member' && (
                  <Button variant="outline" size="sm" onClick={() => setAction({
                    title: 'Remove member', submitLabel: 'Remove member', destructive: true,
                    description: `Remove ${member.displayName} from “${workspace.name}”?`,
                    run: async () => {
                      await deleteApiWorkspacesByWorkspaceIdMembersByUserId({ path: { workspaceId, userId: member.id }, throwOnError: true });
                      await refreshWorkspace();
                    },
                  })}>Remove</Button>
                )}
              </li>
            ))}
          </ul>
        </TabsContent>
      </Tabs>

      {action && <WorkspaceActionDialog action={action} close={() => setAction(null)} />}
      {creatingDocument && <NewDocumentDialog open onOpenChange={setCreatingDocument} user={user}
        defaultWorkspaceId={workspace.id} defaultFolderId={folderId} />}
    </>
  );
}
