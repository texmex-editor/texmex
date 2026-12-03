import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, expect, openEditor, openFilesTab, getFiles, uploadFile } from './fixtures';

/**
 * Gap 4 verification (FE_INTEGRATION_REVIEW.md): the file picker inputs in
 * FilesTab carry the `accept` attribute derived from ACCEPTED_FILE_EXTENSIONS.
 *
 * Before the fix the inputs had no accept attribute, so the OS picker let
 * users select disallowed files and the server returned a 415 surprise.
 */
test('upload + replace inputs declare an accept allowlist', async ({ page, docId }) => {
  await openEditor(page, docId);
  await openFilesTab(page);
  await page.getByRole('button', { name: 'Upload', exact: true }).click();

  const fileInputs = page.locator('input[type="file"]:not([webkitdirectory])');
  await expect(fileInputs).toHaveCount(2);

  for (let i = 0; i < 2; i += 1) {
    const accept = await fileInputs.nth(i).getAttribute('accept');
    expect(
      accept,
      `Input #${i} should declare an accept attribute (gap 4 fix)`,
    ).not.toBeNull();
    // Sanity-check a few representative extensions from each category.
    expect(accept).toContain('.tex'); // collaborative
    expect(accept).toContain('.png'); // image
    expect(accept).toContain('.pdf'); // pdf
    expect(accept).toContain('.ttf'); // font
  }
});

test('one upload combines files and folders, preserves paths and skips conflicts', async (
  { page, docId },
  testInfo,
) => {
  const request = page.context().request;
  await uploadFile(request, docId, 'chapter/notes.csv', 'original\n');

  const folder = testInfo.outputPath('chapter');
  const sections = join(folder, 'sections');
  await mkdir(sections, { recursive: true });
  await Promise.all([
    writeFile(join(folder, 'intro.tex'), '% intro\n'),
    writeFile(join(sections, 'methods.tex'), '% methods\n'),
    writeFile(join(folder, 'notes.csv'), 'replacement\n'),
    writeFile(join(folder, 'build.aux'), 'unsupported\n'),
  ]);

  await openEditor(page, docId);
  await openFilesTab(page);
  await expect(page.getByRole('button', { name: 'chapter', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Upload', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Upload files and folders' });
  const filePicker = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Add files' }).click();
  await (await filePicker).setFiles([
    { name: 'summary.tex', mimeType: 'text/plain', buffer: Buffer.from('% summary\n') },
    { name: 'credits.tex', mimeType: 'text/plain', buffer: Buffer.from('% credits\n') },
  ]);

  const picker = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Add folders' }).click();
  await (await picker).setFiles(folder);
  await dialog.getByRole('button', { name: 'Upload 6' }).click();

  await expect(page.getByText('Uploaded 4 of 6 files')).toBeVisible();
  const files = await getFiles(request, docId);
  expect(files.map(({ filename }) => filename).sort()).toEqual([
    'chapter/intro.tex',
    'chapter/notes.csv',
    'chapter/sections/methods.tex',
    'credits.tex',
    'main.tex',
    'summary.tex',
  ]);
  const existing = files.find(({ filename }) => filename === 'chapter/notes.csv')!;
  const response = await request.get(`/api/documents/${docId}/files/${existing.id}`);
  expect(await response.text()).toBe('original\n');
});

test('dropping multiple files and a folder uploads directly into the file list', async ({ page, docId }) => {
  await openEditor(page, docId);
  await openFilesTab(page);

  const dataTransfer = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    const first = transfer.items.add(new File(['% first'], 'first.tex'));
    const second = transfer.items.add(new File(['% second'], 'second.tex'));
    const folder = transfer.items.add(new File([], 'chapter'))!;
    Object.defineProperty(transfer, 'items', { value: [first, second, folder] });
    Object.defineProperty(folder, 'webkitGetAsEntry', {
      value: () => ({
        name: 'chapter',
        isDirectory: true,
        createReader() {
          const batches = ['intro.tex', 'methods.tex'].map((name) => [{
            name,
            isFile: true,
            file: (resolve: (file: File) => void) => resolve(new File(['% chapter'], name)),
          }]);
          return { readEntries: (resolve: (entries: unknown[]) => void) => resolve(batches.shift() ?? []) };
        },
      }),
    });
    return transfer;
  });
  const fileList = page.getByRole('region', { name: 'Project files' });
  await fileList.dispatchEvent('dragover', { dataTransfer });
  await fileList.dispatchEvent('drop', { dataTransfer });

  await expect(page.getByText('Uploaded 4 files')).toBeVisible();
  const files = await getFiles(page.context().request, docId);
  expect(files.map(({ filename }) => filename).sort()).toEqual([
    'chapter/intro.tex',
    'chapter/methods.tex',
    'first.tex',
    'main.tex',
    'second.tex',
  ]);
});
