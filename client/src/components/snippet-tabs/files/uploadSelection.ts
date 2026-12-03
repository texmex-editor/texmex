export interface UploadFile {
  file: File;
  filename: string;
}

export function toUploadFile(file: File): UploadFile {
  return { file, filename: file.webkitRelativePath || file.name };
}

export async function readDroppedFiles(dataTransfer: DataTransfer) {
  const files: UploadFile[] = [];
  let unreadablePath: string | undefined;

  // Capture the entries and fallback Files before the drop event returns.
  const droppedItems = Array.from(dataTransfer.items)
    .filter((item) => item.kind === 'file')
    .map((item) => ({
      entry: item.webkitGetAsEntry?.(),
      file: item.getAsFile(),
    }));
  if (droppedItems.length === 0) {
    return { files: Array.from(dataTransfer.files, toUploadFile) };
  }

  async function visit(entry: FileSystemEntry, parentPath: string) {
    const filename = parentPath + entry.name;
    try {
      if (entry.isDirectory) {
        const reader = (entry as FileSystemDirectoryEntry).createReader();
        for (;;) {
          const children = await new Promise<FileSystemEntry[]>((resolve, reject) => {
            reader.readEntries(resolve, reject);
          });
          if (children.length === 0) break;
          for (const child of children) {
            await visit(child, filename + '/');
          }
        }
      } else if (entry.isFile) {
        const file = await new Promise<File>((resolve, reject) => {
          (entry as FileSystemFileEntry).file(resolve, reject);
        });
        files.push({ file, filename });
      }
    } catch {
      unreadablePath ??= filename;
    }
  }

  for (const { entry, file } of droppedItems) {
    if (entry) {
      await visit(entry, '');
    } else if (file) {
      files.push(toUploadFile(file));
    }
  }
  return { files, unreadablePath };
}
