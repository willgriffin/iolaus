import { flushSync, mount, unmount } from 'svelte';
import { fromStore, writable } from 'svelte/store';
import { assert, expect, it, vi } from 'vitest';
import ApplicationReviewPage from './+page.svelte';

type PageData = Parameters<typeof ApplicationReviewPage>[1]['data'];

const kit = vi.hoisted(() => ({
  applyAction: vi.fn(),
  invalidateAll: vi.fn(),
}));

// Run SvelteKit's form enhancement with a stubbed client router and fetch.
vi.mock(
  '../../../../../node_modules/@sveltejs/kit/src/runtime/client/client.js',
  () => ({
    app: { decoders: {} },
    applyAction: kit.applyAction,
    invalidateAll: kit.invalidateAll,
  }),
);

it('shows the recorded approval and submission controls after an enhanced approval', async () => {
  const target = document.createElement('div');
  document.body.append(target);
  const initialData: PageData = {
    application: { id: 'application-1', status: 'awaiting_user' },
    answersEditor: {
      ats: '',
      hasSchema: false,
      questions: [],
      reusableAnswerCount: 0,
    },
    liveSubmissionAvailable: false,
    comments: [],
    company: { name: 'Acme' },
    finalApprovalMaterialsCurrent: false,
    materials: [],
    opportunity: { title: 'Engineer' },
    preflight: { requiresOverride: true },
    submissionOptions: { methods: [], roles: [] },
    submissionTaskId: '',
    user: { id: 'user-1' },
  };
  const data = writable(initialData);
  const reactiveData = fromStore(data);
  kit.invalidateAll.mockImplementation(async () => {
    data.set({
      ...initialData,
      application: {
        ...initialData.application,
        finalApprovalAt: '2026-11-02T15:12:00.000Z',
        finalApprovalKind: 'final_submission',
        finalApprovedByUserId: 'user-1',
        status: 'approved',
      },
      finalApprovalMaterialsCurrent: true,
      submissionTaskId: 'submission-task-1',
    });
  });
  const fetchAction = vi.fn(async (_action: URL, _request: RequestInit) =>
    Response.json({ type: 'success', status: 200 }),
  );
  vi.stubGlobal('fetch', fetchAction);
  // happy-dom returns the raw method attribute. Browsers normalize it.
  const formMethod = vi
    .spyOn(HTMLFormElement.prototype, 'method', 'get')
    .mockImplementation(function (this: HTMLFormElement) {
      return (this.getAttribute('method') ?? 'get').toLowerCase();
    });

  let component: ReturnType<typeof mount> | undefined;
  try {
    component = mount(ApplicationReviewPage, {
      target,
      props: {
        get data() {
          return reactiveData.current;
        },
      },
    });
    flushSync();
    const approve = target.querySelector<HTMLButtonElement>(
      '[formaction="?/approveFinal"]',
    );
    assert(approve?.form);
    expect(
      target.querySelector('form[action="?/recordSubmission"]'),
    ).toBeNull();
    approve.form.dispatchEvent(
      new SubmitEvent('submit', {
        bubbles: true,
        cancelable: true,
        submitter: approve,
      }),
    );

    await vi.waitFor(() => expect(kit.applyAction).toHaveBeenCalledOnce());
    expect(fetchAction).toHaveBeenCalledWith(
      expect.objectContaining({ search: '?/approveFinal' }),
      expect.objectContaining({
        method: 'POST',
        body: expect.any(URLSearchParams),
      }),
    );
    const submittedBody = fetchAction.mock.calls[0]?.[1].body;
    assert(submittedBody instanceof URLSearchParams);
    expect(submittedBody.get('finalSubmissionIntent')).toBe('final_submission');
    expect(kit.invalidateAll).toHaveBeenCalledOnce();
    expect(target.querySelector('[role="status"]')?.textContent ?? '').toMatch(
      /Approved for submission at .+ by you/,
    );
    expect(target.querySelector('[formaction="?/approveFinal"]')).toBeNull();
    expect(
      target.querySelector('form[action="?/recordSubmission"]')?.textContent,
    ).toContain('Mark submitted');
    expect(target.querySelector('[name="preflightOverrideReason"]')).toBeNull();
  } finally {
    if (component) await unmount(component);
    target.remove();
    formMethod.mockRestore();
    vi.unstubAllGlobals();
  }
});

it.each([
  ['awaiting_user', true],
  ['submitted', false],
  ['interviewing', false],
])('on a material tab at %s, offers review and tweak actions: %s', async (status, offered) => {
  const target = document.createElement('div');
  document.body.append(target);
  const data: PageData = {
    application: { id: 'application-1', status },
    answersEditor: {
      ats: '',
      hasSchema: false,
      questions: [],
      reusableAnswerCount: 0,
    },
    liveSubmissionAvailable: false,
    comments: [],
    company: { name: 'Fictional Co' },
    finalApprovalMaterialsCurrent: false,
    materials: [
      {
        body: 'Fictional resume body.',
        href: '',
        label: 'Resume',
        materialRecordId: 'asset-1',
        materialRecordType: 'ResumeAsset',
        materialType: 'resume',
        materialVersion: '1',
        path: '',
        pdfHref: '',
        pdfPath: '',
        reviewStatus: 'not_reviewed',
        title: 'Fictional resume',
      },
    ],
    opportunity: { title: 'Fictional Role' },
    preflight: { requiresOverride: false },
    submissionOptions: { methods: [], roles: [] },
    submissionTaskId: '',
    user: { id: 'user-1' },
  };
  // happy-dom returns the raw method attribute. Browsers normalize it.
  const formMethod = vi
    .spyOn(HTMLFormElement.prototype, 'method', 'get')
    .mockImplementation(function (this: HTMLFormElement) {
      return (this.getAttribute('method') ?? 'get').toLowerCase();
    });
  let component: ReturnType<typeof mount> | undefined;
  try {
    component = mount(ApplicationReviewPage, { props: { data }, target });
    flushSync();
    const tab = [
      ...target.querySelectorAll<HTMLButtonElement>('.material-tabs button'),
    ].find((button) => button.textContent?.trim() === 'Resume');
    assert(tab);
    tab.click();
    flushSync();

    const has = (formaction: string) =>
      target.querySelector(`[formaction="${formaction}"]`) !== null;
    expect(has('?/reviewMaterial')).toBe(offered);
    expect(has('?/requestTweaks')).toBe(offered);
    // Comments can be saved in every status, with the material named.
    expect(has('?/addComments')).toBe(true);
    expect(
      target.querySelector<HTMLInputElement>('input[name="materialType"]')
        ?.value,
    ).toBe('resume');
  } finally {
    if (component) await unmount(component);
    target.remove();
    formMethod.mockRestore();
  }
});

it('records an outcome: confirms an ending one and keeps the form when refused', async () => {
  const target = document.createElement('div');
  document.body.append(target);
  const data: PageData = {
    application: {
      id: 'application-1',
      status: 'submitted',
      submittedAt: '2026-11-02T15:12:00.000Z',
    },
    answersEditor: {
      ats: '',
      hasSchema: false,
      questions: [],
      reusableAnswerCount: 0,
    },
    liveSubmissionAvailable: false,
    comments: [],
    company: { name: 'Fictional Co' },
    finalApprovalMaterialsCurrent: false,
    materials: [],
    opportunity: { title: 'Fictional Role' },
    preflight: { requiresOverride: false },
    submissionOptions: { methods: [], roles: [] },
    submissionTaskId: '',
    user: { id: 'user-1' },
  };
  const fetchAction = vi.fn(async (_action: URL, _request: RequestInit) =>
    // As SvelteKit answers a refused action: the status is on the response.
    Response.json(
      { type: 'error', error: { message: 'Fictional refusal.' } },
      { status: 409 },
    ),
  );
  vi.stubGlobal('fetch', fetchAction);
  // happy-dom returns the raw method attribute. Browsers normalize it.
  const formMethod = vi
    .spyOn(HTMLFormElement.prototype, 'method', 'get')
    .mockImplementation(function (this: HTMLFormElement) {
      return (this.getAttribute('method') ?? 'get').toLowerCase();
    });
  kit.applyAction.mockClear();
  kit.invalidateAll.mockClear();
  let component: ReturnType<typeof mount> | undefined;
  try {
    component = mount(ApplicationReviewPage, { props: { data }, target });
    flushSync();
    const form = target.querySelector<HTMLFormElement>(
      'form[action="?/recordOutcome"]',
    );
    assert(form);
    const choose = (value: string) => {
      const radio = form.querySelector<HTMLInputElement>(
        `input[name="outcome"][value="${value}"]`,
      );
      assert(radio);
      radio.click();
      flushSync();
    };
    const confirm = () =>
      form.querySelector<HTMLInputElement>('input[name="confirmOutcome"]');

    // Nothing to confirm for an interview; a rejection asks first.
    choose('interviewing');
    expect(confirm()).toBeNull();
    choose('rejected');
    expect(confirm()?.required).toBe(true);
    expect(form.querySelector('button[type="submit"]')?.textContent).toContain(
      'Record as rejected',
    );

    const box = confirm();
    assert(box);
    box.click();
    const note = form.querySelector<HTMLTextAreaElement>(
      'textarea[name="outcomeNote"]',
    );
    assert(note);
    note.value = 'Fictional note.';
    form.dispatchEvent(
      new SubmitEvent('submit', { bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() => expect(fetchAction).toHaveBeenCalledOnce());
    expect(fetchAction.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ search: '?/recordOutcome' }),
    );
    const body = fetchAction.mock.calls[0]?.[1].body;
    assert(body instanceof URLSearchParams);
    expect(body.get('outcome')).toBe('rejected');
    expect(body.get('confirmOutcome')).toBe('on');
    expect(body.get('outcomeNote')).toBe('Fictional note.');
    expect(body.get('outcomeDate')).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    // A refusal is shown in the form, with what was typed still there.
    await vi.waitFor(() =>
      expect(target.querySelector('[role="alert"]')?.textContent).toBe(
        'Fictional refusal.',
      ),
    );
    expect(kit.applyAction).not.toHaveBeenCalled();
    expect(note.value).toBe('Fictional note.');
  } finally {
    if (component) await unmount(component);
    target.remove();
    formMethod.mockRestore();
    vi.unstubAllGlobals();
  }
});
