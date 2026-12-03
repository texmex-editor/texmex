import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { ACCEPTED_FILE_EXTENSIONS } from '@/utils/fileCategories';
import { Loader2, Upload, X } from 'lucide-react';
import React, { useRef, useState, type ChangeEvent } from 'react';
import { toUploadFile, type UploadFile } from './uploadSelection';

interface FilesUploadDialogProps {
  disabled: boolean;
  uploading: boolean;
  onUpload: (files: UploadFile[]) => void;
}

export function FilesUploadDialog({ disabled, uploading, onUpload }: FilesUploadDialogProps) {
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState<UploadFile[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  function changeOpen(nextOpen: boolean) {
    setOpen(nextOpen);
    if (!nextOpen) setSelection([]);
  }

  function addFiles(event: ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(event.currentTarget.files ?? [], toUploadFile);
    event.currentTarget.value = '';
    setSelection((previous) => {
      const byName = new Map(previous.map((item) => [item.filename, item]));
      for (const item of picked) byName.set(item.filename, item);
      return Array.from(byName.values());
    });
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button type="button" size="xs" variant="outline" disabled={disabled}>
          {uploading ? <Loader2 className="size-3 animate-spin" /> : <Upload className="size-3" />}
          Upload
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Upload files and folders</DialogTitle>
          <DialogDescription>
            Add files and folders to the same upload. Files keep their names and folder paths.
          </DialogDescription>
        </DialogHeader>
        <input
          ref={fileInput}
          type="file"
          multiple
          accept={ACCEPTED_FILE_EXTENSIONS.join(',')}
          className="hidden"
          onChange={addFiles}
        />
        <input
          ref={folderInput}
          type="file"
          multiple
          {...{ webkitdirectory: '' }}
          className="hidden"
          onChange={addFiles}
        />
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => fileInput.current?.click()}>
            Add files
          </Button>
          <Button type="button" variant="outline" onClick={() => folderInput.current?.click()}>
            Add folders
          </Button>
        </div>
        {selection.length > 0 && (
          <ul className="max-h-[30vh] overflow-auto rounded-md border p-1" aria-label="Selected files">
            {selection.map(({ filename }) => (
              <li key={filename} className="flex items-center justify-between gap-2 px-2">
                <span className="min-w-0 break-all">{filename}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="shrink-0"
                  aria-label={`Remove ${filename}`}
                  onClick={() => setSelection((previous) => previous.filter((item) => item.filename !== filename))}
                >
                  <X />
                </Button>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => changeOpen(false)}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={disabled || selection.length === 0}
            onClick={() => {
              onUpload(selection);
              changeOpen(false);
            }}
          >
            {selection.length > 0 ? `Upload ${selection.length}` : 'Upload'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
