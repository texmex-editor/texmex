import React, { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Ellipsis, Upload } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import type { Doc } from 'yjs';
import { deleteApiTemplatesByIdDraftByDraftId, putApiTemplatesByIdDraftByDraftId } from '@/client';
import { getApiTemplatesByIdQueryKey, getApiTemplatesQueryKey } from '@/client/@tanstack/react-query.gen';
import { WorkspaceActionDialog } from '@/components/WorkspaceActionDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { saveDocumentState } from '@/lib/documentState';
import { getApiErrorMessage } from '@/utils/apiError';

type TemplateDraftActionsProps = {
  templateId: string;
  documentId: string;
  document: Doc | null;
};

export function TemplateDraftActions({ templateId, documentId, document }: TemplateDraftActionsProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [discarding, setDiscarding] = useState(false);
  const publish = useMutation({
    mutationFn: async (ydoc: Doc) => {
      await saveDocumentState(documentId, ydoc);
      await putApiTemplatesByIdDraftByDraftId({ path: { id: templateId, draftId: documentId }, throwOnError: true });
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getApiTemplatesQueryKey() }),
        queryClient.invalidateQueries({ queryKey: getApiTemplatesByIdQueryKey({ path: { id: templateId } }) }),
      ]);
      toast.success('Template published.');
    },
    onError: error => toast.error(getApiErrorMessage(error) ?? 'Could not publish the template.'),
  });

  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <Badge variant="secondary" className="hidden lg:inline-flex">Template draft</Badge>
      <Button size="sm" disabled={!document || publish.isPending || discarding}
        onClick={() => { if (document) publish.mutate(document); }}>
        <Upload /> {publish.isPending ? 'Publishing…' : 'Publish template'}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="icon" variant="ghost" aria-label="Template draft actions" disabled={publish.isPending}><Ellipsis /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem variant="destructive" onSelect={() => setDiscarding(true)}>Discard draft</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {discarding && <WorkspaceActionDialog close={() => setDiscarding(false)} action={{
        title: 'Discard template draft',
        description: 'Any unpublished changes in this draft will be lost.',
        submitLabel: 'Discard draft',
        destructive: true,
        run: async () => {
          await deleteApiTemplatesByIdDraftByDraftId({ path: { id: templateId, draftId: documentId }, throwOnError: true });
          navigate('/');
        },
      }} />}
    </div>
  );
}
