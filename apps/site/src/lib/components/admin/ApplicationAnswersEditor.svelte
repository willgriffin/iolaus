<script lang="ts" module>
export type AnswersEditorQuestion = {
  id: string;
  label: string;
  required: boolean;
  /** True when a value is stored on this application. */
  answered: boolean;
  /** The value to show: stored, else a profile or library suggestion. */
  value: string;
  storedValue: string;
  source: 'application' | 'library' | 'profile' | 'missing';
  control: 'choice' | 'email' | 'long_text' | 'text' | 'yes_no';
  options: string[];
  suggested: boolean;
  savedForReuse: boolean;
  rememberedByDefault: boolean;
  /** Label of the saved question a cross-wording answer came from. */
  libraryLabel?: string;
};

type FieldState = 'failed' | 'idle' | 'saved' | 'saving';

export function answerFieldId(questionId: string): string {
  return `answer-${questionId.replace(/[^A-Za-z0-9_-]/g, '_')}`;
}
</script>

<script lang="ts">
import { deserialize } from '$app/forms';
import { beforeNavigate, goto, invalidateAll } from '$app/navigation';
import { onMount, untrack } from 'svelte';

let {
  questions,
  action = '?/provideAnswers',
  manageHref = '/admin/onboarding#saved-answers',
  locked = false,
}: {
  questions: AnswersEditorQuestion[];
  action?: string;
  manageHref?: string;
  /** Read-only: the application has gone out or its materials are locked. */
  locked?: boolean;
} = $props();

// Saves go to the page this editor was opened on, wherever the browser has
// moved to by the time a queued one is sent.
let actionUrl = untrack(() => action);
onMount(() => {
  actionUrl = new URL(action, window.location.href).href;
});

const shownStored = (question: AnswersEditorQuestion) =>
  question.answered ? question.value : '';

// What each field shows. Seeded from the page data and refreshed from it
// only for fields the user is not in the middle of changing.
let values = $state<Record<string, string>>(
  untrack(() =>
    Object.fromEntries(
      questions.map((question) => [question.id, question.value]),
    ),
  ),
);
// What the server last confirmed as stored for each field.
let stored = $state<Record<string, string>>(
  untrack(() =>
    Object.fromEntries(
      questions.map((question) => [question.id, shownStored(question)]),
    ),
  ),
);
let fieldState = $state<Record<string, FieldState>>({});
let fieldError = $state<Record<string, string>>({});
// Long answers and choices are remembered only on request, per field.
let remember = $state<Record<string, boolean>>({});


// The suggestion each unanswered field was last prefilled with.
const suggestion: Record<string, string> = untrack(() =>
  Object.fromEntries(
    questions.map((question) => [
      question.id,
      question.suggested ? question.value : '',
    ]),
  ),
);

$effect(() => {
  const list = questions;
  untrack(() => {
    for (const question of list) {
      const next = shownStored(question);
      const hint = question.suggested ? question.value : '';
      const shown = values[question.id];
      const before = stored[question.id] ?? '';
      if (!(question.id in values)) {
        values[question.id] = next || hint;
      } else if (
        !pending.has(question.id) &&
        fieldState[question.id] !== 'saving'
      ) {
        // Follow the page data only where the user has not typed over it:
        // a field still showing what was stored follows the stored value,
        // and an untouched suggestion follows a changed suggestion. A
        // suggestion the user cleared stays cleared.
        if (shown === before && before !== next) {
          values[question.id] = next || hint;
        } else if (
          !before &&
          !next &&
          shown &&
          shown === suggestion[question.id] &&
          hint !== shown
        ) {
          values[question.id] = hint;
        }
      }
      stored[question.id] = next;
      suggestion[question.id] = hint;
    }
  });
});

// Edited fields waiting to be sent. One request is in flight at a time,
// because each save is checked against the application's current revision.
const pending = new Set<string>();
// Fields whose last request failed. The server may have stored the answer
// before the failure, so what is stored is unknown: the field is sent again,
// whatever it shows, until a request for it succeeds.
const unconfirmed = new Set<string>();
// Suggestions the user accepted as they stood, by the value accepted.
const acceptedSuggestion: Record<string, string> = {};
// The answers in the request now on its way. Until it returns, these are
// what the server is about to hold, so a later edit is compared with them
// and not with the older confirmed value.
let inFlight: Record<string, string> = {};
let running: Promise<void> | null = null;

function isDirty(question: AnswersEditorQuestion): boolean {
  // Surrounding spaces are not part of an answer: they are never sent.
  return (values[question.id] ?? '').trim() !== (stored[question.id] ?? '');
}

// An edited field. A suggestion the user has not touched is not an edit: it
// is stored only when the user asks for it.
function needsSave(question: AnswersEditorQuestion): boolean {
  const id = question.id;
  const shown = (values[id] ?? '').trim();
  if (id in inFlight) return shown !== inFlight[id];
  if (!isDirty(question)) return false;
  return !(!stored[id] && shown === (suggestion[id] ?? ''));
}

// True while an answer is on its way, waiting, edited or not confirmed.
function hasUnsaved(): boolean {
  return (
    running !== null ||
    pending.size > 0 ||
    unconfirmed.size > 0 ||
    questions.some(needsSave)
  );
}

function queue(question: AnswersEditorQuestion, force = false): void {
  if (locked) return;
  // Nothing is sent for a field that still shows what is stored: a save
  // sends the application back for approval.
  if (!force && !needsSave(question) && !unconfirmed.has(question.id)) {
    return;
  }
  pending.add(question.id);
  fieldState[question.id] = 'saving';
  fieldError[question.id] = '';
  running ??= run().finally(() => {
    running = null;
  });
}

async function run(): Promise<void> {
  while (pending.size > 0) {
    const ids = [...pending];
    pending.clear();
    const sent: Record<string, string> = {};
    const remembered: string[] = [];
    const body = new FormData();
    for (const id of ids) {
      const value = (values[id] ?? '').trim();
      // A suggestion accepted as it stood is already someone's saved
      // answer or a profile fact: only an answer the user wrote is new.
      // The acceptance is noted when first sent: a later retry of the same
      // value is still an accepted suggestion, whatever the page data says
      // by then.
      if (value && !stored[id] && value === (suggestion[id] ?? '')) {
        acceptedSuggestion[id] = value;
      }
      if (
        questionById.get(id)?.rememberedByDefault &&
        value !== (suggestion[id] ?? '') &&
        value !== acceptedSuggestion[id]
      ) {
        body.set(`rememberShort:${id}`, 'on');
      }
      // The answer is sent only when it differs from what is stored, so a
      // request to remember an unchanged answer never rewrites it.
      if (value !== (stored[id] ?? '') || unconfirmed.has(id)) {
        sent[id] = value;
        body.set(`answer:${id}`, value);
      }
      if (remember[id] && value) {
        remembered.push(id);
        body.set(`reuse:${id}`, 'on');
      }
    }
    let failure = '';
    if (Object.keys(sent).length > 0 || remembered.length > 0) {
      inFlight = sent;
      try {
        const response = await fetch(actionUrl, {
          body,
          headers: {
            accept: 'application/json',
            'x-sveltekit-action': 'true',
          },
          method: 'POST',
        });
        const result = deserialize(await response.text());
        if (result.type === 'error') {
          failure =
            (result.error as { message?: string } | undefined)?.message ||
            'The answer could not be saved.';
        } else if (result.type !== 'success') {
          failure = 'The answer could not be saved.';
        }
      } catch {
        failure = 'The answer could not be saved. Check your connection.';
      }
      inFlight = {};
    }
    for (const id of ids) {
      if (failure) {
        fieldState[id] = 'failed';
        fieldError[id] = failure;
        unconfirmed.add(id);
        continue;
      }
      unconfirmed.delete(id);
      if (id in sent) {
        stored[id] = sent[id];
        if ((values[id] ?? '').trim() === sent[id]) values[id] = sent[id];
      }
      // A tick made while the request was in flight was not sent with it:
      // it stays set for the next pass.
      if (remembered.includes(id)) remember[id] = false;
      // A field edited again while the request was in flight is still
      // waiting, and one being typed in is not saved yet.
      if (!pending.has(id)) {
        fieldState[id] =
          (values[id] ?? '').trim() === (stored[id] ?? '') ? 'saved' : 'idle';
      }
    }
    if (!failure) await invalidateAll();
  }
}

/**
 * Send every edited field and wait for the result. Resolves false when a
 * field could not be saved, so a decision is not taken on stale answers.
 */
export async function flush(): Promise<boolean> {
  for (const question of questions) queue(question);
  while (running) await running;
  return !questions.some((question) => fieldState[question.id] === 'failed');
}

/** Store the suggestions shown for unanswered questions. */
export function useSuggestions(): void {
  for (const question of questions) {
    if (question.suggested && !stored[question.id] && values[question.id]) {
      queue(question, true);
    }
  }
}

function sourceLabel(question: AnswersEditorQuestion): string {
  if (question.source === 'profile') return 'From your profile';
  if (question.source === 'library') {
    return question.libraryLabel
      ? `From your saved answer to “${question.libraryLabel}”, which asks the same thing`
      : 'From a saved answer';
  }
  return '';
}

function setChoice(question: AnswersEditorQuestion, value: string): void {
  values[question.id] = value;
  // Picking the suggested choice is how the user accepts it, so it is sent
  // even though the field already showed it.
  const id = question.id;
  queue(question, value !== (id in inFlight ? inFlight[id] : (stored[id] ?? '')));
}

// A locked application shows what is recorded on it and nothing else.
const shown = (id: string) => (locked ? (stored[id] ?? '') : (values[id] ?? ''));

// Leaving waits for answers still being saved, and stays when one failed.
let leaving = false;
beforeNavigate((navigation) => {
  if (locked || leaving || navigation.willUnload) return;
  if (navigation.type !== 'link' && navigation.type !== 'popstate') return;
  if (!hasUnsaved()) return;
  const to = navigation.to?.url;
  navigation.cancel();
  void flush().then(async (saved) => {
    if (!to) return;
    // A save that keeps failing must not hold the user on the page.
    if (
      !saved &&
      !window.confirm(
        'Some answers could not be saved. Leave anyway? Choose Cancel to stay and try again.',
      )
    ) {
      return;
    }
    leaving = true;
    try {
      await goto(to);
    } finally {
      leaving = false;
    }
  });
});

function beforeUnload(event: BeforeUnloadEvent): void {
  if (locked || !hasUnsaved()) return;
  event.preventDefault();
  event.returnValue = '';
}

const questionById = $derived(
  new Map(questions.map((question) => [question.id, question])),
);

const suggestedCount = $derived(
  questions.filter(
    (question) =>
      question.suggested && !stored[question.id] && values[question.id],
  ).length,
);
</script>

<svelte:window onbeforeunload={beforeUnload} />

<div class="answers-editor" role="group" aria-label="Application answers">
  <p class="answers-note">
    {#if locked}
      These answers can no longer be changed.
    {:else}
      Answers save as you go. Short answers are remembered for future
      applications.
    {/if}
    <a href={manageHref}>Manage saved answers</a>
  </p>
  {#if suggestedCount > 0 && !locked}
    <p class="answers-suggested">
      <span
        >{suggestedCount === 1
          ? '1 answer is suggested but not saved on this application yet.'
          : `${suggestedCount} answers are suggested but not saved on this application yet.`}</span
      >
      <button type="button" class="link-button" onclick={useSuggestions}>
        {suggestedCount === 1 ? 'Use it' : 'Use them all'}
      </button>
    </p>
  {/if}
  <ul class="answers-fields">
    {#each questions as question (question.id)}
      {@const fieldId = answerFieldId(question.id)}
      {@const state = fieldState[question.id] ?? 'idle'}
      {@const unsavedSuggestion =
        question.suggested && !stored[question.id] && Boolean(values[question.id])}
      <li
        class:is-missing={question.required && !stored[question.id]}
        data-control={question.control}
      >
        <div class="answers-field-head">
          {#if question.control === 'yes_no'}
            <span class="answer-label" id={`${fieldId}-label`}
              >{question.label || question.id}</span
            >
          {:else}
            <label class="answer-label" for={fieldId}
              >{question.label || question.id}</label
            >
          {/if}
          {#if question.required}
            <span class="answer-required">Required</span>
          {/if}
        </div>

        {#if question.control === 'yes_no'}
          <div
            class="answer-choices"
            role="radiogroup"
            aria-labelledby={`${fieldId}-label`}
            aria-required={question.required}
            id={fieldId}
            tabindex="-1"
          >
            {#each ['Yes', 'No'] as choice}
              <label class="answer-choice">
                <input
                  type="radio"
                  name={`answer:${question.id}`}
                  value={choice}
                  checked={shown(question.id) === choice}
                  disabled={locked}
                  onclick={() => setChoice(question, choice)}
                />
                <span>{choice}</span>
              </label>
            {/each}
            {#if !question.required && shown(question.id) && !locked}
              <button
                type="button"
                class="link-button"
                onclick={() => setChoice(question, '')}
              >
                Clear<span class="visually-hidden">: {question.label}</span>
              </button>
            {/if}
          </div>
        {:else if question.control === 'choice'}
          <select
            id={fieldId}
            name={`answer:${question.id}`}
            aria-required={question.required}
            disabled={locked}
            value={shown(question.id)}
            onchange={(event) =>
              setChoice(question, event.currentTarget.value)}
          >
            <option value="">Choose…</option>
            {#each question.options as option}
              <option value={option}>{option}</option>
            {/each}
          </select>
        {:else if locked && question.control === 'long_text'}
          <textarea
            id={fieldId}
            name={`answer:${question.id}`}
            aria-required={question.required}
            rows={shown(question.id).length > 160 ? 6 : 3}
            disabled
            value={shown(question.id)}
          ></textarea>
        {:else if locked}
          <input
            id={fieldId}
            name={`answer:${question.id}`}
            aria-required={question.required}
            type="text"
            disabled
            value={shown(question.id)}
          />
        {:else if question.control === 'long_text'}
          <textarea
            id={fieldId}
            name={`answer:${question.id}`}
            aria-required={question.required}
            rows={(values[question.id] ?? '').length > 160 ? 6 : 3}
            disabled={locked}
            bind:value={values[question.id]}
            onblur={() => queue(question)}
          ></textarea>
        {:else}
          <input
            id={fieldId}
            name={`answer:${question.id}`}
            aria-required={question.required}
            type={question.control === 'email' ? 'email' : 'text'}
            autocomplete="off"
            disabled={locked}
            bind:value={values[question.id]}
            onblur={() => queue(question)}
          />
        {/if}

        <div class="answers-field-foot">
          {#if locked}
            <!-- Read-only: nothing to accept or remember. -->
          {:else if unsavedSuggestion}
            <span class="answer-source"
              >{sourceLabel(question) || 'Suggested'} · not saved yet</span
            >
            <button
              type="button"
              class="link-button"
              onclick={() => queue(question, true)}
            >
              Use this answer<span class="visually-hidden">: {question.label}</span>
            </button>
          {:else if sourceLabel(question) && !isDirty(question) && state === 'idle'}
            <span class="answer-source">{sourceLabel(question)}</span>
          {/if}
          {#if !question.rememberedByDefault && !locked}
            {#if question.savedForReuse && !isDirty(question)}
              <span class="answer-remembered"
                >Remembered for future applications</span
              >
            {:else if values[question.id]}
              <label class="answer-remember">
                <input
                  type="checkbox"
                  bind:checked={remember[question.id]}
                  onchange={() => {
                    if (remember[question.id]) queue(question, true);
                  }}
                />
                <span>Remember this answer for future applications</span>
              </label>
            {/if}
          {/if}
          <!-- Last in the row, so a state appearing never moves a control
               the pointer is already on. -->
          <span class="answer-state" role="status" data-state={state}>
            {#if state === 'saving'}
              Saving…
            {:else if state === 'failed'}
              Not saved. {fieldError[question.id]}
            {:else if state === 'saved'}
              Saved
            {/if}
          </span>
          {#if state === 'failed'}
            <button
              type="button"
              class="link-button"
              onclick={() => queue(question, true)}
            >
              Try again<span class="visually-hidden">: {question.label}</span>
            </button>
          {/if}
        </div>
      </li>
    {/each}
  </ul>
</div>

<style>
  .answers-editor {
    display: grid;
    gap: 14px;
  }

  .answers-note,
  .answers-suggested {
    margin: 0;
    font: var(--smrt-typography-body-small-font);
    color: var(--smrt-color-on-surface-variant);
  }

  .answers-note a {
    color: var(--smrt-color-primary);
    font-weight: 700;
    text-decoration: underline;
  }

  .answers-suggested {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 10px;
    align-items: baseline;
    padding: 8px 10px;
    border: 1px solid var(--smrt-color-outline-variant);
    border-radius: 6px;
    background: var(--smrt-color-surface-container-low);
    color: var(--smrt-color-on-surface);
  }

  .answers-fields {
    margin: 0;
    padding: 0;
    list-style: none;
    display: grid;
    gap: 18px;
  }

  .answers-fields li {
    display: grid;
    gap: 6px;
    min-width: 0;
    scroll-margin-top: 80px;
  }

  .answers-field-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 8px;
  }

  .answer-label {
    font: var(--smrt-typography-body-medium-font);
    font-weight: 700;
    color: var(--smrt-color-on-surface);
    overflow-wrap: anywhere;
  }

  .answer-required {
    font: 700 10px/1.4 var(--smrt-font-family-mono, monospace);
    text-transform: uppercase;
    color: var(--smrt-color-on-surface-variant);
  }

  li.is-missing .answer-required {
    color: var(--smrt-color-error);
  }

  input[type='text'],
  input[type='email'],
  select,
  textarea {
    width: 100%;
    min-height: 40px;
    box-sizing: border-box;
    padding: 8px 10px;
    border: 1px solid var(--smrt-color-outline-variant);
    border-radius: 6px;
    background: var(--smrt-color-surface);
    color: var(--smrt-color-on-surface);
    font: var(--smrt-typography-body-medium-font);
  }

  textarea {
    resize: vertical;
  }

  li.is-missing input[type='text'],
  li.is-missing input[type='email'],
  li.is-missing select,
  li.is-missing textarea {
    border-color: var(--smrt-color-error);
  }

  .answer-choices {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }

  .answer-choice {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-height: 40px;
    min-width: 88px;
    box-sizing: border-box;
    padding: 0 14px;
    border: 1px solid var(--smrt-color-outline-variant);
    border-radius: 6px;
    background: var(--smrt-color-surface);
    color: var(--smrt-color-on-surface);
    font: var(--smrt-typography-body-medium-font);
    cursor: pointer;
  }

  .answer-choice:has(input:checked) {
    border-color: var(--smrt-color-primary);
    box-shadow: inset 0 0 0 1px var(--smrt-color-primary);
  }

  .answers-field-foot {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 12px;
    min-height: 18px;
    font: var(--smrt-typography-body-small-font);
    color: var(--smrt-color-on-surface-variant);
  }

  .answer-state:empty {
    display: none;
  }

  .answer-state[data-state='failed'] {
    color: var(--smrt-color-error);
  }

  .answer-remember {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .link-button {
    padding: 0;
    border: 0;
    background: none;
    color: var(--smrt-color-primary);
    font: inherit;
    font-weight: 700;
    text-decoration: underline;
    cursor: pointer;
  }
</style>
