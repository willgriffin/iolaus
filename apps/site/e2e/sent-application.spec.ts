import { test as base, expect } from '@playwright/test';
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

// An application sent on an employer's own site is recorded in one step
// (#454). The posting below cannot be fetched (the name never resolves), so
// this also covers saving from what was typed.
test('an application already sent elsewhere is saved as submitted, once', async ({
  page,
}, testInfo) => {
  const key = `${testInfo.project.name}-${testInfo.repeatEachIndex}-${Date.now()}`;
  const url = `https://fictional-careers.example.invalid/jobs/${key}`;
  const title = `Fictional widget tester ${key}`;

  await page.goto('/admin/applications');
  await page.getByRole('link', { name: 'Add one I already sent' }).click();
  await expect(
    page.getByRole('heading', { name: 'Add an application you already sent' }),
  ).toBeVisible();
  // The form fits the viewport.
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);

  // A missing field is named and focused; what was typed stays.
  await page.getByLabel('Link to the job posting').fill(`${url}?utm_source=x`);
  await page.getByLabel('Employer').fill('Fictional Widgets Ltd');
  await page.getByRole('button', { name: 'Save as submitted' }).click();
  await expect(page.getByRole('alert')).toHaveText('Enter the job title.');
  await expect(page.getByLabel('Job title')).toBeFocused();
  await expect(page.getByLabel('Employer')).toHaveValue(
    'Fictional Widgets Ltd',
  );

  // Keyboard only from here.
  await page.keyboard.type(title);
  await page.getByLabel('Pay, as the posting states it').fill('Fictional 10');
  await page.getByLabel('Notes').fill('Fictional note about this one.');
  await page.getByLabel('Notes').press('Tab');
  await page.keyboard.press('Enter');

  await expect(page).toHaveURL(/\/admin\/applications\/(?!sent)[^/]+\/?$/);
  const applicationUrl = page.url();
  // The review page opens with no packet, shows the record, and offers
  // nothing to approve.
  await expect(
    page.getByRole('region', { name: 'Submission record' }),
  ).toBeVisible();
  // The employer is in the facts, not only inside the notes row.
  await expect(
    page.locator('.review-facts dd').getByText('Fictional Widgets Ltd', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Approve application' }),
  ).toHaveCount(0);
  // The notes typed in the form are on the record, and nothing offers to
  // reopen a submitted application.
  await expect(
    page.getByText('Fictional note about this one.').first(),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Request tweaks' }),
  ).toHaveCount(0);

  // It is in the list, as submitted.
  await page.goto('/admin/applications');
  await expect(page.getByText(title).first()).toBeVisible();

  // Sending the same posting again opens the first application.
  await page.goto('/admin/applications/sent');
  await page.getByLabel('Link to the job posting').fill(`${url}?gclid=abc`);
  await page.getByLabel('Job title').fill(`${title} again`);
  await page.getByLabel('Employer').fill('Fictional Widgets Ltd');
  await page.getByRole('button', { name: 'Save as submitted' }).click();
  await expect(page).toHaveURL(
    new RegExp(`${new URL(applicationUrl).pathname}\\?already=1$`),
  );
  await expect(page.getByText(/nothing new\s+was saved/)).toBeVisible();

  // What happened next is recorded from the application's page (#461).
  await page.goto(applicationUrl);
  const outcome = page.getByRole('region', { name: 'Outcome', exact: true });
  const record = page.getByRole('region', { name: 'Submission record' });
  const status = page
    .locator('.review-facts div')
    .filter({ has: page.locator('dt', { hasText: /^Status$/ }) })
    .locator('dd');
  await expect(status).toHaveText('submitted');
  await expect(outcome.getByRole('radio')).toHaveCount(4);
  await outcome.getByRole('radio', { name: 'Interviewing' }).check();
  await expect(outcome.getByRole('checkbox')).toHaveCount(0);
  await outcome.getByLabel('Note (optional)').fill('Fictional first call.');
  await outcome.getByRole('button', { name: 'Record as interviewing' }).click();
  await expect(status).toHaveText('interviewing');
  // The submission record stays, and nothing offers an approval.
  await expect(record).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Approve application' }),
  ).toHaveCount(0);
  // Only what the lifecycle allows next is offered.
  await expect(outcome.getByRole('radio')).toHaveCount(3);
  // What was recorded is shown back, with its note (#465).
  const history = page.getByRole('region', { name: 'Recorded outcomes' });
  await expect(history.getByRole('listitem')).toHaveCount(1);
  await expect(history.getByRole('listitem')).toContainText('Interviewing');
  await expect(history.getByRole('listitem')).toContainText(
    'Fictional first call.',
  );
  // The form is fresh for the next outcome, with a date in it again.
  await expect(outcome.getByLabel('Date')).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
  await expect(outcome.getByLabel('Note (optional)')).toHaveValue('');
  await expect(
    outcome.getByRole('radio', { name: 'Interviewing' }),
  ).toHaveCount(0);

  // The follow-up work is closed and the interview task is open, named
  // for the job.
  await page.goto('/admin/tasks?task_search=' + encodeURIComponent(title));
  await expect(
    page.getByText(`Prepare interview: ${title}`).first(),
  ).toBeAttached();
  await expect(
    page.getByText(/Follow up on submitted application/),
  ).toHaveCount(0);

  // A rejection ends the application, so it asks first. Checked at phone
  // width: nothing spills sideways and the controls are usable.
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(applicationUrl);
  await outcome
    .getByRole('radio', { name: 'Rejected by the employer' })
    .check();
  const confirm = outcome.getByRole('checkbox');
  await expect(confirm).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    ),
  ).toBe(true);
  // The form does not go without the confirmation (the server refuses it
  // too; that is covered by the service spec).
  await outcome.getByRole('button', { name: 'Record as rejected' }).click();
  expect(
    await confirm.evaluate((box: HTMLInputElement) => box.validity.valid),
  ).toBe(false);
  await expect(status).toHaveText('interviewing');
  await confirm.check();
  await outcome.getByRole('button', { name: 'Record as rejected' }).click();
  await expect(status).toHaveText('rejected');
  await expect(outcome).toHaveCount(0);
  await expect(record).toBeVisible();

  // No open work is left for it.
  await page.goto('/admin/tasks?task_search=' + encodeURIComponent(title));
  await expect(page.getByText('Open work only.')).toBeVisible();
  await expect(page.getByText(new RegExp(title))).toHaveCount(0);
});
