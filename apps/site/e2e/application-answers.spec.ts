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

async function fieldValues(page: Page): Promise<Record<string, string>> {
  const editor = page.getByRole('form', {
    name: 'Application answers editor',
  });
  return {
    colour: await editor.getByLabel('Fictional favourite colour').inputValue(),
    notes: await editor.getByLabel('Fictional notes').inputValue(),
    shape: await editor.getByLabel('Fictional favourite shape').inputValue(),
  };
}

async function saveAnswers(page: Page): Promise<void> {
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.url().includes('provideAnswers'),
  );
  // The page reloads its data once the action result is applied; the form is
  // only settled after that.
  const reloaded = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' &&
      response.url().includes('__data.json'),
  );
  await page.getByRole('button', { name: 'Save answers' }).click();
  expect((await saved).ok()).toBe(true);
  expect((await reloaded).ok()).toBe(true);
}

// Saving one answer must leave every other field showing its stored value,
// with no reload: a field that goes blank would be read as a deliberate
// clearing by the next save and delete that answer.
for (const arrival of ['a direct load', 'in-app navigation'] as const) {
  test(`saving one answer keeps the other fields filled after ${arrival}`, async ({
    page,
  }, testInfo) => {
    const id = answersApplicationId(testInfo.project.name);
    if (arrival === 'a direct load') {
      await page.goto(`/admin/applications/${id}`);
    } else {
      // Arrive by a client-side navigation, so the page is rendered in the
      // browser instead of from the server's markup.
      // The marker is lost on a full page load, so it proves the navigation
      // stayed in the browser. A click before the router has started does a
      // full load; try again until the router handles it.
      await expect(async () => {
        await page.goto('/admin/applications');
        await page.evaluate((href) => {
          (window as unknown as { fictionalMarker?: boolean }).fictionalMarker =
            true;
          const link = document.createElement('a');
          link.href = href;
          link.textContent = 'Fictional answers application';
          document.body.prepend(link);
          link.click();
        }, `/admin/applications/${id}`);
        await expect(page).toHaveURL(
          new RegExp(`/admin/applications/${id}/?$`),
        );
        expect(
          await page.evaluate(
            () =>
              (window as unknown as { fictionalMarker?: boolean })
                .fictionalMarker === true,
          ),
        ).toBe(true);
      }).toPass({ timeout: 20_000 });
    }
    await page
      .getByRole('navigation', { name: 'Application materials' })
      .getByRole('button', { name: 'Q&A', exact: true })
      .click();

    const before = await fieldValues(page);
    expect(before.shape).toBe('Fictional hexagon');
    expect(before.notes).toBe('Fictional stored notes.');

    const edited = `Fictional ${arrival} ${Date.now()}`;
    await page.getByLabel('Fictional favourite colour').fill(edited);
    // A reuse tick is a one-time request: it must not stay set for the next
    // save.
    const reuse = page.locator('input[name="reuse:fictional_shape"]');
    await reuse.check();
    await saveAnswers(page);
    await expect
      .poll(() => fieldValues(page))
      .toEqual({
        ...before,
        colour: edited,
      });
    await expect(reuse).not.toBeChecked();

    // A second save with nothing changed stores nothing and clears nothing.
    await saveAnswers(page);
    expect(await fieldValues(page)).toEqual({ ...before, colour: edited });

    await page.reload();
    await page
      .getByRole('navigation', { name: 'Application materials' })
      .getByRole('button', { name: 'Q&A', exact: true })
      .click();
    expect(await fieldValues(page)).toEqual({ ...before, colour: edited });
  });
}
