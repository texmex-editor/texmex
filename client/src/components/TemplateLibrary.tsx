import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ellipsis, LayoutTemplate, Pencil, Plus } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { deleteApiTemplatesById, postApiTemplatesByIdDraft, type AuthResponse, type TemplateListResponse } from '@/client';
import { getApiTemplatesOptions, getApiTemplatesQueryKey } from '@/client/@tanstack/react-query.gen';
import { EditTemplateDialog } from '@/components/EditTemplateDialog';
import { NewDocumentDialog } from '@/components/NewDocumentDialog';
import { WorkspaceActionDialog } from '@/components/WorkspaceActionDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { workspaceScope } from '@/lib/workspaces';
import { getApiErrorMessage } from '@/utils/apiError';
import { toEditorPath } from '@/utils/documentRouting';
import { formatCategoryLabel } from '@/utils/templateCategories';

type TemplateLibraryProps = {
  user: AuthResponse;
  workspaceId?: string;
  search?: string;
};

export function TemplateLibrary({ user, workspaceId, search = '' }: TemplateLibraryProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const templatesQuery = useQuery({ ...getApiTemplatesOptions(), refetchInterval: 10000 });
  const [editingSettings, setEditingSettings] = useState<TemplateListResponse | null>(null);
  const [deleting, setDeleting] = useState<TemplateListResponse | null>(null);
  const [usingTemplate, setUsingTemplate] = useState<TemplateListResponse | null>(null);
  const edit = useMutation({
    mutationFn: async (id: string) => {
      const { data } = await postApiTemplatesByIdDraft({ path: { id }, throwOnError: true });
      if (!data.id) throw new Error('The template draft has no document ID.');
      return toEditorPath(data.id, data.entrypoint);
    },
    onSuccess: path => navigate(path),
    onError: error => toast.error(getApiErrorMessage(error) ?? 'Could not open the template editor.'),
  });

  const templates = (templatesQuery.data ?? []).filter(template =>
    template.id && !template.isSystem &&
    (workspaceId ? template.workspaceId === workspaceId : Boolean(template.workspaceId || template.canManage)),
  );
  const term = search.trim().toLowerCase();
  const matching = templates.filter(template => [
    template.title, template.description, template.ownerDisplayName, template.workspaceName,
  ].some(value => value?.toLowerCase().includes(term)) || !term);

  if (!workspaceId && templatesQuery.isSuccess && !matching.length) return null;

  return (
    <section className="space-y-3" aria-label="Templates">
      <h3 className="flex items-center gap-2 font-semibold"><LayoutTemplate className="size-4 text-primary" /> Templates</h3>
      {templatesQuery.isPending && <p className="text-sm text-muted-foreground">Loading templates…</p>}
      {templatesQuery.isError && <p role="alert" className="text-sm text-destructive">Could not load templates.</p>}
      {templatesQuery.isSuccess && !matching.length && <p className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">
        This workspace has no templates yet. Open a document and choose “Save as template” to add one.
      </p>}
      {matching.length > 0 && (
        <ul className="divide-y rounded-xl border border-primary/20 bg-primary/5">
          {matching.map(template => {
            if (!template.id) return null;
            const id = template.id;
            const title = template.title || 'Untitled template';
            return (
              <li key={id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5 sm:px-4">
                <LayoutTemplate aria-hidden className="size-5 shrink-0 text-primary" />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{title}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {formatCategoryLabel(template.category)} · {template.workspaceName || (template.isPublic ? 'Public' : 'Personal')}
                  </p>
                  {template.description && <p className="line-clamp-2 text-sm text-muted-foreground">{template.description}</p>}
                </div>
                <Badge variant="outline">Template</Badge>
                <Button size="sm" variant="outline" onClick={() => setUsingTemplate(template)}>
                  <Plus /> Use template
                </Button>
                {template.canManage && (
                  <>
                    <Button size="sm" variant="ghost" disabled={edit.isPending}
                      onClick={() => edit.mutate(id)} aria-label={`Edit template "${title}"`}>
                      <Pencil /> Edit content
                    </Button>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button size="icon" variant="ghost" aria-label={`Manage template "${title}"`}><Ellipsis /></Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => setEditingSettings(template)}>Template settings</DropdownMenuItem>
                        <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(template)}>Delete template</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {editingSettings && <EditTemplateDialog template={editingSettings} account={workspaceScope(user)} onClose={() => setEditingSettings(null)} />}
      {deleting?.id && (
        <WorkspaceActionDialog close={() => setDeleting(null)} action={{
          title: 'Delete template',
          submitLabel: 'Delete template',
          description: `Delete “${deleting.title || 'Untitled template'}” and its editing drafts?`,
          destructive: true,
          run: async () => {
            const id = deleting.id;
            if (!id) return;
            await deleteApiTemplatesById({ path: { id }, throwOnError: true });
            await queryClient.invalidateQueries({ queryKey: getApiTemplatesQueryKey() });
          },
        }} />
      )}
      {usingTemplate?.id && (
        <NewDocumentDialog open onOpenChange={open => { if (!open) setUsingTemplate(null); }}
          user={user} defaultWorkspaceId={usingTemplate.workspaceId ?? ''}
          defaultTemplateId={usingTemplate.id} />
      )}
    </section>
  );
}
