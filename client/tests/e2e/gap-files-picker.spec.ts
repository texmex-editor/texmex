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

test('folder upload preserves nested paths and skips conflicts and unsupported files', async (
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
  const picker = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Upload folder' }).click();
  await (await picker).setFiles(folder);

  await expect(page.getByText('Uploaded 2 of 4 files')).toBeVisible();
  const files = await getFiles(request, docId);
  expect(files.map(({ filename }) => filename).sort()).toEqual([
    'chapter/intro.tex',
    'chapter/notes.csv',
    'chapter/sections/methods.tex',
    'main.tex',
  ]);
  const existing = files.find(({ filename }) => filename === 'chapter/notes.csv')!;
  const response = await request.get(`/api/documents/${docId}/files/${existing.id}`);
  expect(await response.text()).toBe('original\n');
});
