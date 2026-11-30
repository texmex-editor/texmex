import { expect, registerUser, test } from './fixtures';

test('workspace management and document location defaults', async ({ page, user, browser }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Workspaces', exact: true }).click();
  await page.getByRole('button', { name: 'New workspace', exact: true }).click();
  await page.getByLabel('Workspace name').fill('Project team');
  await page.getByRole('button', { name: 'Create workspace', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Project team', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Manage workspace' }).click();
  await page.getByRole('menuitem', { name: 'Rename workspace' }).click();
  await page.getByLabel('Workspace name').fill('Research team');
  await page.getByRole('button', { name: 'Save name', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Research team', exact: true })).toBeVisible();

  const memberContext = await browser.newContext();
  try {
    const member = await registerUser(memberContext.request, 'member');
    await page.getByRole('tab', { name: 'Members' }).click();
    await page.getByRole('button', { name: 'Add member', exact: true }).click();
    const memberDialog = page.getByRole('dialog', { name: 'Add member' });
    await memberDialog.getByLabel('Email address').fill(member.email);
    await memberDialog.getByRole('button', { name: 'Add member', exact: true }).click();
    await expect(page.getByText(member.email, { exact: true })).toBeVisible();
    const memberWorkspaces = await memberContext.request.get('http://localhost:5173/api/workspaces');
    expect(memberWorkspaces.ok()).toBeTruthy();
    expect(await memberWorkspaces.json()).toEqual([expect.objectContaining({ name: 'Research team', role: 'member' })]);
  } finally {
    await memberContext.close();
  }
  await page.getByRole('tab', { name: 'Documents' }).click();

  for (const name of ['Projects', 'Drafts']) {
    await page.getByRole('button', { name: 'New folder', exact: true }).click();
    await page.getByLabel('Folder name').fill(name);
    await page.getByRole('button', { name: 'Create folder', exact: true }).click();
    await page.getByRole('link', { name, exact: true }).click();
  }

  const folderUrl = new URL(page.url());
  const workspaceId = folderUrl.pathname.split('/').at(-1);
  const folderId = folderUrl.searchParams.get('folder');
  expect(workspaceId).toBeTruthy();
  expect(folderId).toBeTruthy();

  await page.getByRole('button', { name: 'New document', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Create Document' });
  await expect(dialog.getByLabel('Save to')).toHaveValue(workspaceId!);
  await expect(dialog.getByLabel('Folder')).toHaveValue(folderId!);
  await expect(dialog.getByRole('option', { name: 'Projects / Drafts' })).toBeAttached();
  await dialog.getByPlaceholder('My new project').fill('Workspace draft');
  await dialog.getByRole('button', { name: 'Create document', exact: true }).click();
  await page.waitForURL('**/documents/*#*');

  await page.getByRole('link', { name: 'Workspace', exact: true }).click();
  await expect(page).toHaveURL(folderUrl.href);
  await expect(page.getByRole('link', { name: 'Workspace draft', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'New document', exact: true }).click();
  await dialog.getByLabel('Save to').selectOption({ label: 'Personal documents' });
  await expect(dialog.getByLabel('Folder')).toHaveCount(0);
  await dialog.getByPlaceholder('My new project').fill(`Personal draft for ${user.displayName}`);
  await dialog.getByRole('button', { name: 'Create document', exact: true }).click();
  await page.waitForURL('**/documents/*#*');
  const docId = new URL(page.url()).hash.slice(1);
  const response = await page.request.get(`/api/documents/${docId}`);
  expect(response.ok()).toBeTruthy();
  expect((await response.json()).workspaceId).toBeNull();
});

test('moves an existing personal document and changes its workspace folder', async ({ page, user }) => {
  const create = async (url: string, data: object) => {
    const response = await page.request.post(url, { data });
    expect(response.status()).toBe(201);
    return (await response.json()).id as string;
  };
  const source = await create('/api/workspaces', { name: 'Source workspace' });
  const target = await create('/api/workspaces', { name: 'Target workspace' });
  const parent = await create(`/api/workspaces/${target}/folders`, { name: 'Projects' });
  const child = await create(`/api/workspaces/${target}/folders`, { name: 'Drafts', parentId: parent });
  const title = `Report for ${user.displayName}`;
  await create('/api/documents', { title });

  await page.goto('/');
  await page.getByRole('button', { name: 'Move', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Move document' });
  const workspace = dialog.getByLabel('Destination workspace');
  const folder = dialog.getByLabel('Destination folder');
  const submit = dialog.getByRole('button', { name: 'Move document' });
  await workspace.selectOption(source);
  await expect(folder).toHaveValue('');
  await submit.click();
  await expect(dialog).toHaveCount(0);

  await page.goto(`/workspaces/${source}`);
  await page.getByRole('button', { name: `Actions for document ${title}` }).click();
  await page.getByRole('menuitem', { name: 'Move document' }).click();
  await expect(workspace).toHaveValue(source);
  await expect(submit).toBeDisabled();
  await workspace.selectOption(target);
  await folder.selectOption({ label: 'Projects / Drafts' });
  await submit.click();
  await expect(page.getByRole('link', { name: title })).toHaveCount(0);

  await page.goto(`/workspaces/${target}?folder=${child}`);
  await expect(page.getByRole('link', { name: title })).toBeVisible();
});
