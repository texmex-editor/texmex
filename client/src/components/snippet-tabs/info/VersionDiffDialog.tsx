import React from 'react';
import { skipToken, useQuery } from '@tanstack/react-query';
import * as monaco from 'monaco-editor';
import {
  getApiDocumentsByDocumentIdVersionsByVersionIdFilesByFileId,
  getApiDocumentsByIdFilesByFileId,
} from '@/client';
import {
  getApiDocumentsByDocumentIdVersionsByVersionIdOptions,
  getApiDocumentsByIdFilesOptions,
} from '@/client/@tanstack/react-query.gen';
import type { FileResponse, VersionFileResponse } from '@/client/types.gen';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { isCategoryTextEditable, normalizeFileCategory } from '@/utils/fileCategories';
import { ensureLatexLanguageRegistered, LATEX_LANGUAGE_ID } from '@/utils/monacoLatex';

type VersionDiffDialogProps = {
  docId: string;
  versionId: string;
  label: string;
  onClose: () => void;
  onRestore?: () => void;
};

type FilePair = {
  id: string;
  saved?: VersionFileResponse;
  current?: FileResponse;
};

function getFilePairs(savedFiles: VersionFileResponse[], currentFiles: FileResponse[]) {
  const files = new Map<string, FilePair>();
  for (const saved of savedFiles) {
    if (saved.id) files.set(saved.id, { id: saved.id, saved });
  }
  for (const current of currentFiles) {
    if (current.id) {
      files.set(current.id, { ...files.get(current.id), id: current.id, current });
    }
  }
  return [...files.values()].sort((left, right) =>
    (left.current?.filename ?? left.saved?.filename ?? '').localeCompare(
      right.current?.filename ?? right.saved?.filename ?? '',
    ),
  );
}

function compareBinaryFiles(saved: ArrayBuffer, current: ArrayBuffer) {
  const savedBytes = new Uint8Array(saved);
  const currentBytes = new Uint8Array(current);
  return savedBytes.length === currentBytes.length &&
    savedBytes.every((byte, index) => byte === currentBytes[index])
    ? 'File contents are identical.'
    : 'Binary file contents differ.';
}

function TextDiff({ original, modified, language }: {
  original: string;
  modified: string;
  language: string;
}) {
  const host = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!host.current) return;
    ensureLatexLanguageRegistered();

    const originalModel = monaco.editor.createModel(original, language);
    const modifiedModel = monaco.editor.createModel(modified, language);
    const editor = monaco.editor.createDiffEditor(host.current, {
      theme: 'vs-dark',
      automaticLayout: true,
      renderSideBySide: true,
      readOnly: true,
      originalEditable: false,
      minimap: { enabled: false },
      wordWrap: 'on',
      scrollBeyondLastLine: false,
      fontSize: 13,
      ignoreTrimWhitespace: false,
    });
    editor.setModel({ original: originalModel, modified: modifiedModel });

    const frame = window.requestAnimationFrame(() => editor.layout());
    return () => {
      window.cancelAnimationFrame(frame);
      editor.dispose();
      originalModel.dispose();
      modifiedModel.dispose();
    };
  }, [original, modified, language]);

  return <div ref={host} className="h-[55vh] min-h-64 overflow-hidden rounded-md border border-border" />;
}

export function VersionDiffDialog({ docId, versionId, label, onClose, onRestore }: VersionDiffDialogProps) {
  const [selectedFileId, setSelectedFileId] = React.useState('');
  const version = useQuery(getApiDocumentsByDocumentIdVersionsByVersionIdOptions({
    path: { documentId: docId, versionId },
  }));
  const currentFiles = useQuery(getApiDocumentsByIdFilesOptions({ path: { id: docId } }));
  const files = getFilePairs(version.data?.files ?? [], currentFiles.data ?? []);
  const selected = files.find(file => file.id === selectedFileId)
    ?? files.find(file => file.id === version.data?.entrypointFileId)
    ?? files[0];
  const saved = selected?.saved;
  const current = selected?.current;
  const fileId = selected?.id;
  const filename = current?.filename ?? saved?.filename ?? '';
  const isText = saved?.isText ?? isCategoryTextEditable(normalizeFileCategory(current?.category));

  const contents = useQuery({
    queryKey: ['version-file-comparison', docId, versionId, fileId, saved?.hasContent, current?.createdAt],
    queryFn: fileId && version.isSuccess && currentFiles.isSuccess ? async ({ signal }) => {
      const options = { parseAs: 'arrayBuffer', throwOnError: true, signal } as const;
      const [original, modified] = await Promise.all([
        saved?.hasContent ? getApiDocumentsByDocumentIdVersionsByVersionIdFilesByFileId({
          ...options, path: { documentId: docId, versionId, fileId },
        }) : null,
        current ? getApiDocumentsByIdFilesByFileId({
          ...options, path: { id: docId, fileId },
        }) : null,
      ]);
      return {
        original: original?.data instanceof ArrayBuffer ? original.data : null,
        modified: modified?.data instanceof ArrayBuffer ? modified.data : null,
      };
    } : skipToken,
  });

  const { original, modified } = contents.data ?? {};
  const language = (current?.isCollaborative ?? saved?.isText) && /\.(tex|bib|cls|sty|tikz|pgf|cfg)$/i.test(filename)
    ? LATEX_LANGUAGE_ID
    : 'plaintext';
  let status: string | null = null;
  if (version.isError || currentFiles.isError || contents.isError) {
    status = 'Could not load the file comparison.';
  } else if (version.isPending || currentFiles.isPending || (selected && contents.isPending)) {
    status = 'Loading file comparison…';
  } else if (!selected) {
    status = 'There are no project files to compare.';
  } else if (saved && !saved.hasContent) {
    status = 'This version saved the file path only. Its previous contents are unavailable.';
  } else if (!isText) {
    status = original && modified
      ? compareBinaryFiles(original, modified)
      : saved ? 'File removed from the current project.' : 'File added since this version.';
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[95vh] overflow-y-auto sm:max-w-[95vw]">
        <DialogHeader>
          <DialogTitle>Compare {label}</DialogTitle>
          <DialogDescription>Saved version on the left, current project on the right.</DialogDescription>
        </DialogHeader>

        {selected && (
          <div className="space-y-2">
            <label className="flex flex-wrap items-center gap-2">
              <span className="font-medium">Project file</span>
              <select
                className="min-w-0 max-w-full rounded-md border border-border bg-background px-2 py-1.5"
                value={selected.id}
                onChange={event => setSelectedFileId(event.target.value)}
              >
                {files.map(({ id, saved, current }) => (
                  <option key={id} value={id}>
                    {current?.filename ?? saved?.filename}
                    {!saved ? ' (added)' : !current ? ' (removed)' : saved.filename !== current.filename ? ' (moved)' : ''}
                  </option>
                ))}
              </select>
            </label>
            {saved?.filename !== current?.filename && (
              <div className="grid grid-cols-2 gap-3 break-all text-xs text-muted-foreground">
                <span>{saved?.filename ?? 'Absent in saved version'}</span>
                <span>{current?.filename ?? 'Absent in current project'}</span>
              </div>
            )}
          </div>
        )}

        {status ? (
          <p role="status" className="rounded-md border border-border p-4 text-muted-foreground">{status}</p>
        ) : (
          <TextDiff
            original={original ? new TextDecoder().decode(original) : ''}
            modified={modified ? new TextDecoder().decode(modified) : ''}
            language={language}
          />
        )}

        {onRestore && (
          <DialogFooter>
            <Button type="button" onClick={onRestore}>Restore project</Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
