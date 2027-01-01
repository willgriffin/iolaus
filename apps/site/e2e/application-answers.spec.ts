import { readFileSync } from 'node:fs';
import { test as base, expect, type Page } from '@playwright/test';
import { attachRuntimeFailure } from './evidence.js';

const test = base.extend({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright fixture dependencies are destructured.
  baseURL: async ({}, use) => {
    if (!process.env.IOLAUS_E2E_ORIGIN) throw new Error('E2E origin missing');
    await use(process.env.IOLAUS_E2E_ORIGIN);
  },
  // biome-ignore lint/correctness/noEmptyPattern: Playwright fixture dependencies are destructured.
  storageState: async ({}, use) => {
    if (!process.env.IOLAUS_E2E_AUTH)
      throw new Error('E2E owner session missing');
    await use(process.env.IOLAUS_E2E_AUTH);
  },
});

// biome-ignore lint/correctness/noEmptyPattern: Playwright fixture dependencies are destructured.
test.afterEach(async ({}, testInfo) => await attachRuntimeFailure(testInfo));

function answersApplicationId(project: string): string {
  const fixture = JSON.parse(
    readFileSync(process.env.IOLAUS_E2E_FIXTURE as string, 'utf8'),
  ) as { answersApplicationIds: Record<string, string> };
  const id = fixture.answersApplicationIds[project];
  if (!id) throw new Error(`No answers application for ${project}`);
  return id;
}

const editor = (page: Page) =>
  page.getByRole('group', { name: 'Application answers' });
const field = (page: Page, label: string) =>
  editor(page).locator('.answers-fields > li').filter({ hasText: label });
const savedState = (page: Page, label: string) =>
  field(page, label).getByRole('status');
const decision = (page: Page) =>
  page.getByRole('form', { name: 'Review decision' });
const approve = (page: Page) =>
  decision(page).getByRole('button', { name: 'Approve application' });

async function openAnswers(page: Page): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Application materials' })
    .getByRole('button', { name: 'Q&A', exact: true })
    .click();
  await expect(editor(page)).toBeVisible();
}

async function textValues(page: Page): Promise<Record<string, string>> {
  return {
    colour: await editor(page)
      .getByLabel('Fictional favourite colour')
      .inputValue(),
    notes: await editor(page).getByLabel('Fictional notes').inputValue(),
    shape: await editor(page)
      .getByLabel('Fictional favourite shape')
      .inputValue(),
  };
}

// The answer fields each save request carries.
function recordSaves(page: Page): string[][] {
  const saves: string[][] = [];
  page.on('request', (request) => {
    if (
      request.method() !== 'POST' ||
      !request.url().includes('provideAnswers')
    )
      return;
    saves.push(
      [...(request.postData() ?? '').matchAll(/name="(answer:[^"]+)"/g)].map(
        (match) => match[1],
      ),
    );
  });
  return saves;
}

test('each kind of question has its own control, saves on its own, and unblocks approval', async ({
  page,
}, testInfo) => {
  const id = answersApplicationId(testInfo.project.name);
  await page.goto(`/admin/applications/${id}`);
  await openAnswers(page);
  const saves = recordSaves(page);

  // No save button, no instructions for an agent, no checkbox per question.
  await expect(page.getByRole('button', { name: 'Save answers' })).toHaveCount(
    0,
  );
  await expect(
    editor(page).getByText('Answers save as you go.', { exact: false }),
  ).toBeVisible();
  await expect(
    editor(page).getByRole('link', { name: 'Manage saved answers' }),
  ).toHaveAttribute('href', '/admin/onboarding#saved-answers');

  // Controls follow the stored question type.
  const colour = editor(page).getByLabel('Fictional favourite colour');
  const notes = editor(page).getByLabel('Fictional notes');
  const contact = editor(page).getByLabel('Fictional contact address');
  const size = editor(page).getByLabel('Fictional size');
  const agreement = editor(page).getByRole('radiogroup', {
    name: 'Fictional agreement',
  });
  expect(await colour.evaluate((node) => node.tagName)).toBe('INPUT');
  expect(await notes.evaluate((node) => node.tagName)).toBe('TEXTAREA');
  await expect(contact).toHaveAttribute('type', 'email');
  expect(await size.evaluate((node) => node.tagName)).toBe('SELECT');
  await expect(agreement.getByRole('radio')).toHaveCount(2);

  // Start from a known state, whatever an earlier attempt left behind.
  if ((await size.inputValue()) !== '') {
    await size.selectOption('');
    await expect(savedState(page, 'Fictional size')).toHaveText('Saved');
  }
  if (await agreement.getByRole('button', { name: 'Clear' }).isVisible()) {
    // Either a stored answer (a save follows) or a suggestion remembered
    // from another application (nothing to save).
    await agreement.getByRole('button', { name: 'Clear' }).click();
    await expect(
      agreement.getByRole('radio', { name: 'Yes' }),
    ).not.toBeChecked();
  }
  await expect(
    editor(page).locator('.answer-state[data-state="saving"]'),
  ).toHaveCount(0);
  saves.length = 0;

  // A required answer is missing: approval is unavailable and the question
  // is named, with a link to it.
  const missing = decision(page).getByRole('group', {
    name: 'Required answers missing',
  });
  await expect(missing.getByRole('listitem')).toHaveText(['Fictional size']);
  await expect(approve(page)).toBeDisabled();
  await missing.getByRole('button', { name: 'Fictional size' }).click();
  await expect(size).toBeFocused();

  // Choosing an option saves that field alone and unblocks approval.
  await size.selectOption('Fictional medium');
  await expect(savedState(page, 'Fictional size')).toHaveText('Saved');
  expect(saves).toEqual([['answer:fictional_size']]);
  await expect(missing).toHaveCount(0);
  await expect(approve(page)).toBeEnabled();
  // Nothing is sent for the user here, and the panel says so.
  await expect(decision(page)).toContainText(
    "you submit on the employer's site",
  );

  // Yes / No is a choice, and an optional one can be cleared again.
  await agreement.getByRole('radio', { name: 'Yes' }).check();
  await expect(savedState(page, 'Fictional agreement')).toHaveText('Saved');
  expect(saves.at(-1)).toEqual(['answer:fictional_agree']);

  // A failed save says so, keeps what was typed, and can be retried.
  const address = `fictional-${Date.now()}@example.invalid`;
  await page.route('**/*provideAnswers*', (route) => route.abort(), {
    times: 1,
  });
  await contact.fill(address);
  await contact.blur();
  await expect(savedState(page, 'Fictional contact address')).toContainText(
    'Not saved',
  );
  await expect(contact).toHaveValue(address);
  await field(page, 'Fictional contact address')
    .getByRole('button', { name: 'Try again' })
    .click();
  await expect(savedState(page, 'Fictional contact address')).toHaveText(
    'Saved',
  );

  // A save can be stored and its response lost. Typing the old value back
  // must then send it, not read as already saved.
  await page.route(
    '**/*provideAnswers*',
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await contact.fill(`lost-${address}`);
  await contact.blur();
  await expect(savedState(page, 'Fictional contact address')).toContainText(
    'Not saved',
  );
  await contact.fill(address);
  await contact.blur();
  await expect(savedState(page, 'Fictional contact address')).toHaveText(
    'Saved',
  );
  await page.reload();
  await openAnswers(page);
  await expect(contact).toHaveValue(address);

  // Editing one text answer sends that one alone; the others keep theirs.
  const before = await textValues(page);
  const edited = `Fictional colour ${Date.now()}`;
  saves.length = 0;
  await colour.fill(edited);
  await colour.blur();
  await expect(savedState(page, 'Fictional favourite colour')).toHaveText(
    'Saved',
  );
  expect(saves).toEqual([['answer:fictional_colour']]);
  expect(await textValues(page)).toEqual({ ...before, colour: edited });

  // A long answer is remembered only on request. Ticking straight after
  // typing (the tick lands while the answer is still being saved) must still
  // reach the library, without sending the answer twice.
  saves.length = 0;
  const reuseRequests: string[] = [];
  page.on('request', (request) => {
    if ((request.postData() ?? '').includes('name="reuse:fictional_notes"'))
      reuseRequests.push(request.url());
  });
  await notes.fill(`Fictional notes ${Date.now()}`);
  await field(page, 'Fictional notes')
    .getByLabel('Remember this answer for future applications')
    // The box clears itself once the request is sent, so this is a click,
    // not a state to hold.
    .click();
  await expect(
    field(page, 'Fictional notes').getByText(
      'Remembered for future applications',
    ),
  ).toBeVisible();
  // The answer goes once, and the request to remember it reaches the
  // server: with the answer, or on its own when the tick lands mid-save.
  await expect.poll(() => reuseRequests.length).toBe(1);
  expect(saves.flat()).toEqual(['answer:fictional_notes']);
  await expect(
    editor(page).locator('.answer-state[data-state="saving"]'),
  ).toHaveCount(0);
  const remembered = await textValues(page);

  // Leaving a field unchanged sends nothing.
  saves.length = 0;
  await notes.focus();
  await notes.blur();
  await colour.focus();
  await colour.blur();
  expect(saves).toHaveLength(0);

  // Everything is stored: a reload shows the same answers.
  await page.reload();
  await openAnswers(page);
  expect(await textValues(page)).toEqual(remembered);
  await expect(size).toHaveValue('Fictional medium');
  await expect(agreement.getByRole('radio', { name: 'Yes' })).toBeChecked();
  await expect(contact).toHaveValue(address);
  await expect(approve(page)).toBeEnabled();
});

// The page rendered in the browser (in-app navigation) must behave like the
// one rendered from the server's markup: saving one answer leaves every other
// field showing its stored value.
test('saving one answer keeps the other fields filled after in-app navigation', async ({
  page,
}, testInfo) => {
  const id = answersApplicationId(testInfo.project.name);
  // The marker is lost on a full page load, so it proves the navigation
  // stayed in the browser. A click before the router has started does a full
  // load; try again until the router handles it.
  let attempt = 0;
  await expect(async () => {
    await page.goto('/admin/applications');
    // Give the router longer to start on each try: a slow machine can
    // otherwise lose the race every time.
    await page.waitForTimeout(400 * attempt++);
    await page.evaluate((href) => {
      (window as unknown as { fictionalMarker?: boolean }).fictionalMarker =
        true;
      const link = document.createElement('a');
      link.href = href;
      link.textContent = 'Fictional answers application';
      document.body.prepend(link);
      link.click();
    }, `/admin/applications/${id}`);
    await expect(page).toHaveURL(new RegExp(`/admin/applications/${id}/?$`));
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { fictionalMarker?: boolean })
            .fictionalMarker === true,
      ),
    ).toBe(true);
  }).toPass({ timeout: 25_000 });
  await openAnswers(page);

  const before = await textValues(page);
  expect(before.notes).not.toBe('');
  const edited = `Fictional shape ${Date.now()}`;
  const shape = editor(page).getByLabel('Fictional favourite shape');
  await shape.fill(edited);
  await shape.blur();
  await expect(savedState(page, 'Fictional favourite shape')).toHaveText(
    'Saved',
  );
  expect(await textValues(page)).toEqual({ ...before, shape: edited });

  await page.reload();
  await openAnswers(page);
  expect(await textValues(page)).toEqual({ ...before, shape: edited });
});

// A request held until released, to act while a save is on its way.
async function holdNextSave(page: Page): Promise<() => void> {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    '**/*provideAnswers*',
    async (route) => {
      await gate;
      await route.continue();
    },
    { times: 1 },
  );
  return release;
}

const settled = async (page: Page) =>
  await expect(
    editor(page).locator('.answer-state[data-state="saving"]'),
  ).toHaveCount(0);

test('an answer changed back while its save is on its way ends as shown', async ({
  page,
}, testInfo) => {
  const id = answersApplicationId(testInfo.project.name);
  await page.goto(`/admin/applications/${id}`);
  await openAnswers(page);
  const saves = recordSaves(page);
  const agreement = editor(page).getByRole('radiogroup', {
    name: 'Fictional agreement',
  });
  const colour = editor(page).getByLabel('Fictional favourite colour');

  // A choice: start from a stored No.
  await agreement.getByRole('radio', { name: 'No' }).check();
  await settled(page);
  await page.reload();
  await openAnswers(page);
  await expect(agreement.getByRole('radio', { name: 'No' })).toBeChecked();

  saves.length = 0;
  let release = await holdNextSave(page);
  await agreement.getByRole('radio', { name: 'Yes' }).check();
  await expect.poll(() => saves.length).toBe(1);
  await agreement.getByRole('radio', { name: 'No' }).check();
  release();
  await expect(savedState(page, 'Fictional agreement')).toHaveText('Saved');
  // The Yes on its way was followed by the No now shown.
  expect(saves).toEqual([
    ['answer:fictional_agree'],
    ['answer:fictional_agree'],
  ]);
  await page.reload();
  await openAnswers(page);
  await expect(agreement.getByRole('radio', { name: 'No' })).toBeChecked();

  // A text answer: typing the old text back during the save.
  const first = `Fictional first ${Date.now()}`;
  await colour.fill(first);
  await colour.blur();
  await expect(savedState(page, 'Fictional favourite colour')).toHaveText(
    'Saved',
  );
  saves.length = 0;
  release = await holdNextSave(page);
  await colour.fill(`${first} changed`);
  await colour.blur();
  await expect.poll(() => saves.length).toBe(1);
  await colour.fill(first);
  await colour.blur();
  release();
  await expect(savedState(page, 'Fictional favourite colour')).toHaveText(
    'Saved',
  );
  expect(saves).toHaveLength(2);
  await page.reload();
  await openAnswers(page);
  await expect(colour).toHaveValue(first);

  // Text still being typed when a save returns is not sent until the field
  // is left.
  saves.length = 0;
  release = await holdNextSave(page);
  await colour.fill(`${first} again`);
  await colour.blur();
  await expect.poll(() => saves.length).toBe(1);
  await colour.fill(`${first} half`);
  const finished = page.waitForResponse((response) =>
    response.url().includes('provideAnswers'),
  );
  release();
  await finished;
  await settled(page);
  await expect(
    field(page, 'Fictional favourite colour').locator('.answer-state'),
  ).toHaveAttribute('data-state', 'idle');
  expect(saves).toHaveLength(1);
  await colour.blur();
  await expect(savedState(page, 'Fictional favourite colour')).toHaveText(
    'Saved',
  );
  expect(saves).toHaveLength(2);
  await page.reload();
  await openAnswers(page);
  await expect(colour).toHaveValue(`${first} half`);
});

test('leaving the page waits for answers still being saved', async ({
  page,
}, testInfo) => {
  const id = answersApplicationId(testInfo.project.name);
  await page.goto(`/admin/applications/${id}`);
  await openAnswers(page);
  const saves = recordSaves(page);
  const urls: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('provideAnswers'))
      urls.push(new URL(request.url()).pathname);
  });
  const colour = editor(page).getByLabel('Fictional favourite colour');
  const shape = editor(page).getByLabel('Fictional favourite shape');
  const colourValue = `Fictional leaving colour ${Date.now()}`;
  const shapeValue = `Fictional leaving shape ${Date.now()}`;
  await page.evaluate(() => {
    const link = document.createElement('a');
    link.href = '/admin/applications';
    link.textContent = 'Fictional way out';
    document.body.prepend(link);
  });

  const release = await holdNextSave(page);
  await colour.fill(colourValue);
  await colour.blur();
  await expect.poll(() => saves.length).toBe(1);
  // The second answer is queued behind the first when the link is clicked.
  await shape.fill(shapeValue);
  await page.getByRole('link', { name: 'Fictional way out' }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/applications/${id}/?$`));
  release();
  await expect(page).toHaveURL(/\/admin\/applications\/?$/);
  // Both requests went to this application.
  expect(urls).toEqual([
    `/admin/applications/${id}/`,
    `/admin/applications/${id}/`,
  ]);

  await page.goto(`/admin/applications/${id}`);
  await openAnswers(page);
  await expect(colour).toHaveValue(colourValue);
  await expect(shape).toHaveValue(shapeValue);

  // Spaces around an answer are not an edit: nothing is sent, and leaving
  // needs no save.
  saves.length = 0;
  await colour.fill(`${colourValue}  `);
  await colour.blur();
  // A save that fails does not hold the user on the page: they are asked.
  await page.route('**/*provideAnswers*', (route) => route.abort());
  await shape.fill(`${shapeValue} unsaved`);
  await shape.blur();
  await expect(savedState(page, 'Fictional favourite shape')).toContainText(
    'Not saved',
  );
  expect(saves).toEqual([['answer:fictional_shape']]);
  await page.evaluate(() => {
    const link = document.createElement('a');
    link.href = '/admin/applications';
    link.textContent = 'Fictional way out';
    document.body.prepend(link);
  });
  const messages: string[] = [];
  page.once('dialog', (dialog) => {
    messages.push(dialog.message());
    void dialog.dismiss();
  });
  await page.getByRole('link', { name: 'Fictional way out' }).click();
  await expect.poll(() => messages.length).toBe(1);
  await expect(page).toHaveURL(new RegExp(`/admin/applications/${id}/?$`));
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('link', { name: 'Fictional way out' }).click();
  await expect(page).toHaveURL(/\/admin\/applications\/?$/);
  await page.unroute('**/*provideAnswers*');
  await page.goto(`/admin/applications/${id}`);
  await openAnswers(page);
  await expect(shape).toHaveValue(shapeValue);
});
