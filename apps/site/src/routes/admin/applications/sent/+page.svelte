<script lang="ts">
import type { SubmitFunction } from '@sveltejs/kit';
import { getContext } from 'svelte';
import { applyAction, enhance } from '$app/forms';
import { goto } from '$app/navigation';
import {
  ADMIN_HEADER_ACTIONS,
  type AdminHeaderActions,
} from '$lib/admin/header-actions';
import { adminBackLink } from '$lib/admin/navigation';
import AdminBackLink from '$lib/components/admin/AdminBackLink.svelte';

type Values = {
  employer: string;
  notes: string;
  salary: string;
  sentOn: string;
  title: string;
  url: string;
};

let { form } = $props();

const backLink = adminBackLink('Applications', '/admin/applications');
const adminHeader = getContext<AdminHeaderActions | undefined>(
  ADMIN_HEADER_ACTIONS,
);
$effect(() => adminHeader?.register(headerActions));

// Today in the reader's own time zone, as a date input value.
function today(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

const maxDate = today();
let saving = $state(false);
const values = $derived((form?.values ?? {}) as Partial<Values>);
const invalidField = $derived((form?.field ?? '') as string);
let refused = $state('');
const message = $derived(refused || ((form?.message ?? '') as string));

const submit: SubmitFunction = () => {
  saving = true;
  return async ({ result }) => {
    saving = false;
    if (result.type === 'success') {
      const data = result.data as
        | { applicationId?: unknown; existing?: unknown }
        | undefined;
      const applicationId = String(data?.applicationId ?? '');
      if (applicationId) {
        // An application the owner already had is opened as it is, and says
        // that nothing new was saved.
        await goto(
          `/admin/applications/${encodeURIComponent(applicationId)}${
            data?.existing ? '?already=1' : ''
          }`,
        );
        return;
      }
    }
    refused = '';
    if (result.type === 'error') {
      // Keep the form and what was typed instead of an error page.
      refused =
        result.status === 403
          ? 'Your account cannot add job postings here.'
          : 'This could not be saved. Try again.';
      return;
    }
    await applyAction(result);
    if (result.type === 'failure') {
      const field = String(
        (result.data as { field?: unknown } | undefined)?.field ?? '',
      );
      document.getElementById(`sent-${field}`)?.focus();
    }
  };
};
</script>

{#snippet headerActions()}
  <AdminBackLink {...backLink} />
{/snippet}

<svelte:head>
  <title>Add an application you already sent</title>
</svelte:head>

<section class="sent">
  <header>
    <h1>Add an application you already sent</h1>
    <p>
      For an application you sent on the employer's own site. It is saved as
      submitted: nothing is prepared or sent for you.
    </p>
  </header>

  <form method="POST" action="?/record" use:enhance={submit} novalidate>
    {#if message}
      <p class="error" role="alert" id="sent-error">{message}</p>
    {/if}

    <label for="sent-url">Link to the job posting</label>
    <input
      id="sent-url"
      name="url"
      type="url"
      inputmode="url"
      autocomplete="off"
      required
      maxlength="2048"
      placeholder="https://"
      value={values.url ?? ''}
      aria-invalid={invalidField === 'url'}
      aria-describedby={invalidField === 'url' ? 'sent-error' : undefined}
    />

    <label for="sent-title">Job title</label>
    <input
      id="sent-title"
      name="title"
      type="text"
      autocomplete="off"
      required
      maxlength="300"
      value={values.title ?? ''}
      aria-invalid={invalidField === 'title'}
      aria-describedby={invalidField === 'title' ? 'sent-error' : undefined}
    />

    <label for="sent-employer">Employer</label>
    <input
      id="sent-employer"
      name="employer"
      type="text"
      autocomplete="off"
      required
      maxlength="200"
      value={values.employer ?? ''}
      aria-invalid={invalidField === 'employer'}
      aria-describedby={invalidField === 'employer' ? 'sent-error' : undefined}
    />

    <label for="sent-sentOn">Date sent</label>
    <input
      id="sent-sentOn"
      name="sentOn"
      type="date"
      required
      max={maxDate}
      value={values.sentOn ?? maxDate}
      aria-invalid={invalidField === 'sentOn'}
      aria-describedby={invalidField === 'sentOn' ? 'sent-error' : undefined}
    />

    <label for="sent-salary">Pay, as the posting states it <span>(optional)</span></label>
    <input
      id="sent-salary"
      name="salary"
      type="text"
      autocomplete="off"
      maxlength="200"
      value={values.salary ?? ''}
    />

    <label for="sent-notes">Notes <span>(optional)</span></label>
    <textarea id="sent-notes" name="notes" rows="4" maxlength="4000"
      >{values.notes ?? ''}</textarea
    >

    <div class="actions">
      <button type="submit" class="primary" disabled={saving}>
        {saving ? 'Saving…' : 'Save as submitted'}
      </button>
      <a class="button" href="/admin/applications">Cancel</a>
    </div>
  </form>
</section>

<style>
  .sent {
    display: grid;
    gap: var(--smrt-spacing-5);
    max-width: 640px;
    min-width: 0;
  }

  h1,
  p {
    margin: 0;
  }

  h1 {
    font-size: 1.5rem;
  }

  header p {
    margin-top: var(--smrt-spacing-2);
    color: var(--smrt-color-on-surface-variant);
    line-height: 1.5;
  }

  form {
    display: grid;
    gap: 6px;
    min-width: 0;
  }

  label {
    margin-top: var(--smrt-spacing-3);
    color: var(--smrt-color-on-surface-variant);
    font-size: 0.85rem;
    font-weight: 700;
  }

  label span {
    font-weight: 500;
  }

  input,
  textarea {
    box-sizing: border-box;
    width: 100%;
    min-width: 0;
    min-height: 44px;
    border: 1px solid var(--smrt-color-outline-variant);
    border-radius: 6px;
    padding: 10px 11px;
    background: var(--smrt-color-surface);
    color: var(--smrt-color-on-surface);
    font: inherit;
  }

  input[aria-invalid='true'] {
    border-color: var(--smrt-color-error);
  }

  .error {
    color: var(--smrt-color-error);
    font-weight: 700;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--smrt-spacing-3);
    margin-top: var(--smrt-spacing-4);
  }

  .button,
  .primary {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 44px;
    padding: 0 var(--smrt-spacing-4);
    border: 1px solid var(--smrt-color-outline-variant);
    border-radius: 6px;
    background: var(--smrt-color-surface);
    color: var(--smrt-color-primary);
    font: inherit;
    font-weight: 800;
    text-decoration: none;
    cursor: pointer;
  }

  .primary {
    border-color: var(--smrt-color-primary);
    background: var(--smrt-color-primary);
    color: var(--smrt-color-on-primary);
  }

  .primary:disabled {
    opacity: 0.6;
    cursor: progress;
  }
</style>
