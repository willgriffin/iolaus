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
    autoSubmit: {
      ats: '',
      hasSchema: false,
      requiredQuestions: [],
      missingRequiredAnswers: [],
    },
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
