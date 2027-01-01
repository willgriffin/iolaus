<script lang="ts">
import AlertTriangle from '@lucide/svelte/icons/alert-triangle';
import Archive from '@lucide/svelte/icons/archive';
import CheckCircle2 from '@lucide/svelte/icons/check-circle-2';
import ExternalLink from '@lucide/svelte/icons/external-link';
import Package from '@lucide/svelte/icons/package';
import Save from '@lucide/svelte/icons/save';
import Send from '@lucide/svelte/icons/send';
import type { SubmitFunction } from '@sveltejs/kit';
import { tick } from 'svelte';
import { enhance } from '$app/forms';
import ApplicationAnswersEditor, {
  type AnswersEditorQuestion,
  answerFieldId,
} from '$lib/components/admin/ApplicationAnswersEditor.svelte';
import ApplicationOpportunityOverview from '$lib/components/admin/ApplicationOpportunityOverview.svelte';
import { renderSafeMarkdown } from '$lib/markdown-preview';
import {
  applicationApprovalShouldInvalidate,
  applicationMaterialsAreLockedOrLeased,
  hasFinalApplicationApproval,
} from '$lib/objects/application-approval-scope';
import {
  applicationOutcomeOptions,
  applicationStatusDefinitions,
  canTransitionApplicationStatus,
} from '$lib/objects/lifecycle';

type RecordLike = Record<string, unknown> & { id?: string };
type ReviewMaterial = {
  body: string;
  href: string;
  label: string;
  materialRecordId: string;
  materialRecordType: string;
  materialType: string;
  materialVersion: string;
  path: string;
  pdfHref: string;
  pdfPath: string;
  reviewStatus: 'not_reviewed' | 'reviewed';
  title: string;
};
type WorkflowOption = { label: string; value: string };
type AnswersEditorState = {
  ats: string;
  hasSchema: boolean;
  questions: AnswersEditorQuestion[];
  reusableAnswerCount: number;
};
let { data } = $props<{
  data: {
    application: RecordLike;
    answersEditor: AnswersEditorState;
    comments: RecordLike[];
    company: RecordLike | null;
    finalApprovalMaterialsCurrent: boolean;
    liveSubmissionAvailable: boolean;
    answersLocked?: boolean;
    materials: ReviewMaterial[];
    opportunity: RecordLike | null;
    outcomes?: {
      label: string;
      note: string;
      occurredOn: string;
      status: string;
    }[];
    preflight: {
      requiresOverride: boolean;
    };
    submissionOptions: {
      methods: WorkflowOption[];
      roles: WorkflowOption[];
    };
    submissionTaskId: string;
    user?: { id: string } | null;
  };
}>();

function value(record: RecordLike | null | undefined, key: string): string {
  const raw = record?.[key];
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw);
  return JSON.stringify(raw);
}

/** A stored `YYYY-MM-DD` day, shown as that calendar day in any time zone. */
function dayLabel(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return day;
  return new Intl.DateTimeFormat('en', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
    year: 'numeric',
  }).format(date);
}

function dateValue(record: RecordLike, key: string): string {
  const text = value(record, key);
  if (!text) return '';
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return text;
  return new Intl.DateTimeFormat('en', {
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

function commentsFor(materialType: string): RecordLike[] {
  return data.comments.filter(
    (comment: RecordLike) => value(comment, 'materialType') === materialType,
  );
}

function renderedMaterialBody(material: ReviewMaterial): string {
  return renderSafeMarkdown(material.body);
}

function normalizedLabel(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ');
}

function stripMaterialTitlePrefix(title: string, label: string): string {
  const escapedLabel = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return title
    .replace(new RegExp(`^${escapedLabel}\\s*[-:]\\s*`, 'i'), '')
    .trim();
}

function materialDataTitle(material: ReviewMaterial): string {
  const label = material.label.trim();
  const title = material.title.trim();
  if (!title) return '';

  const dataTitle = stripMaterialTitlePrefix(title, label);
  const normalizedTitle = normalizedLabel(dataTitle);
  const redundantTitles = new Set([
    normalizedLabel(label),
    normalizedLabel(`Application ${label}`),
    normalizedLabel(`${label} asset`),
  ]);
  if (material.materialType === 'answers') {
    redundantTitles.add(normalizedLabel('Application answers'));
  }

  return redundantTitles.has(normalizedTitle) ? '' : dataTitle;
}

function pdfPreviewHref(href: string): string {
  if (!href) return '';
  const separator = href.includes('#') ? '&' : '#';
  return `${href}${separator}navpanes=0&pagemode=none`;
}

function submissionMethodFromApplyMethod(value: string): string {
  if (value === 'platform') return 'job_board';
  return value;
}

let activeMaterialType = $state('opportunity');
const visibleMaterials = $derived(
  data.materials.filter(
    (material: ReviewMaterial) => material.materialType !== 'packet',
  ),
);
function tabLabel(material: ReviewMaterial): string {
  return material.materialType === 'answers' ? 'Q&A' : material.label;
}
const resumeMaterial = $derived(
  data.materials.find(
    (material: ReviewMaterial) => material.materialType === 'resume',
  ) ?? null,
);
const applicationStatus = $derived(
  value(data.application, 'status') || 'draft',
);
const canGeneratePacket = $derived(
  !applicationMaterialsAreLockedOrLeased(applicationStatus, data.application) &&
    !applicationApprovalShouldInvalidate(applicationStatus),
);
// Once materials are locked (submitted or closed) there is nothing left to
// review or send back: the server refuses a tweak request, and marking a
// material reviewed no longer leads anywhere. Comments can still be saved.
const canReopenMaterials = $derived(
  !applicationMaterialsAreLockedOrLeased(applicationStatus, data.application),
);
const canRecordSubmission = $derived(
  applicationApprovalShouldInvalidate(applicationStatus) &&
    data.finalApprovalMaterialsCurrent &&
    hasFinalApplicationApproval(data.application),
);
// Approval is offered only where the server accepts it: where the lifecycle
// allows a move to approved (#461).
const canApprove = $derived(
  canTransitionApplicationStatus(applicationStatus, 'approved'),
);
const applicationStatusLabel = $derived(
  applicationStatusDefinitions.find(
    (definition) => definition.value === applicationStatus,
  )?.label ?? applicationStatus,
);
// A submission was recorded: its record stays on the page in every later
// status.
const wasSubmitted = $derived(Boolean(value(data.application, 'submittedAt')));
// What can be recorded next for an application that has been sent: the same
// list the server checks.
const outcomeOptions = $derived(applicationOutcomeOptions(applicationStatus));
// Outcomes already recorded, newest first, with the day and note each was
// given.
const recordedOutcomes = $derived(data.outcomes ?? []);
let chosenOutcome = $state('');
let outcomeRefused = $state('');
const chosenOutcomeOption = $derived(
  outcomeOptions.find((option) => option.value === chosenOutcome),
);
function localToday(): string {
  const now = new Date();
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
let outcomePending = $state(false);
const recordingOutcome: SubmitFunction = ({ cancel }) => {
  // One request at a time: a second would lose to the first and report a
  // conflict over a change that was recorded.
  if (outcomePending) {
    cancel();
    return;
  }
  outcomePending = true;
  outcomeRefused = '';
  return async ({ result, update }) => {
    outcomePending = false;
    if (result.type === 'error') {
      // Keep the form and what was typed instead of an error page.
      const status = result.status ?? 500;
      outcomeRefused =
        status >= 400 && status < 500 && result.error?.message
          ? String(result.error.message)
          : 'The outcome could not be recorded. Try again.';
      return;
    }
    chosenOutcome = '';
    // The form is rebuilt for the new status below, with today's date
    // again; a plain reset would leave the date empty.
    await update({ reset: false });
  };
};
const finalApproverId = $derived(
  value(data.application, 'finalApprovedByUserId'),
);
const finalApproverLabel = $derived(
  finalApproverId === data.user?.id ? 'you' : finalApproverId,
);
const defaultSubmissionMethod = $derived.by(() => {
  const mapped = submissionMethodFromApplyMethod(
    value(data.application, 'applyMethod'),
  );
  if (
    data.submissionOptions.methods.some((option: WorkflowOption) => {
      return option.value === mapped;
    })
  ) {
    return mapped;
  }
  return data.submissionOptions.methods[0]?.value ?? 'company_site';
});
const defaultSubmittedByRole = 'owner';
const applicationTitle = $derived(
  value(data.opportunity, 'title') ||
    value(data.company, 'name') ||
    'Review packet',
);

// Required questions with no answer stored on this application.
const missingRequiredQuestions = $derived(
  data.answersEditor.questions.filter(
    (question: AnswersEditorQuestion) =>
      question.required && !question.answered,
  ),
);
const applicationUrl = $derived(value(data.application, 'applicationUrl'));

let answersEditor = $state<ReturnType<typeof ApplicationAnswersEditor>>();

// A decision is taken on what is stored. Send any answer still being edited
// first, and stop if one could not be saved.
let unsavedAnswerNotice = $state(false);
// Set when "Add one I already sent" opened an application the owner already
// had. Read in the browser only: the page also renders without a location.
let alreadyHadNotice = $state(false);
$effect(() => {
  alreadyHadNotice =
    new URLSearchParams(window.location.search).get('already') === '1';
});
const afterPendingAnswers: SubmitFunction = async ({ action, cancel }) => {
  unsavedAnswerNotice = false;
  // Every decision waits for answers still being saved. Only approval is
  // stopped by one that could not be saved: it is taken on the stored
  // answers, while comments and tweak requests are not.
  const saved = !answersEditor || (await answersEditor.flush());
  if (!saved && action.search.includes('approveFinal')) {
    unsavedAnswerNotice = true;
    activeMaterialType = 'answers';
    cancel();
  }
};

async function showAnswer(questionId: string): Promise<void> {
  activeMaterialType = 'answers';
  await tick();
  const target = document.getElementById(answerFieldId(questionId));
  // A yes/no question's id is on its group: focus the first choice.
  const field =
    target?.querySelector<HTMLElement>('input[type="radio"]') ?? target;
  field?.scrollIntoView({ block: 'center' });
  field?.focus();
}

$effect(() => {
  if (
    activeMaterialType === 'opportunity' ||
    visibleMaterials.some(
      (material: ReviewMaterial) =>
        material.materialType === activeMaterialType,
    )
  ) {
    return;
  }
  activeMaterialType = 'opportunity';
});
</script>

<section class="application-review-page is-split">
  <header class="review-header">
    <div>
      <h1>{applicationTitle}</h1>
      {#if alreadyHadNotice}
        <p class="decision-explainer" role="status">
          You already have this application for that posting, so nothing new
          was saved. Its status is {applicationStatus.replaceAll('_', ' ')}.
        </p>
      {/if}
    </div>
    <div class="header-actions">
      {#if canGeneratePacket && !data.preflight.requiresOverride}
        <form use:enhance method="POST" action="?/generatePacket">
          <button class="secondary-action" type="submit">
            <Package size={16} strokeWidth={2.2} />
            <span>{value(data.application, 'packetAssetId') ? 'Regenerate packet' : 'Generate packet'}</span>
          </button>
        </form>
      {/if}
      {#if applicationStatus !== 'archived'}
        <form use:enhance method="POST" action="?/archiveApplication">
          <button class="secondary-action" type="submit">
            <Archive size={16} strokeWidth={2.2} />
            <span>Archive application</span>
          </button>
        </form>
      {/if}
      <a class="secondary-action" href={`/admin/applications/${data.application.id}/edit`}>
        <ExternalLink size={16} strokeWidth={2.2} />
        <span>Edit application</span>
      </a>
    </div>
  </header>

  <div class="review-main">
    <nav class="material-tabs" aria-label="Application materials">
      <button type="button" class:active={activeMaterialType === 'opportunity'} aria-current={activeMaterialType === 'opportunity' ? 'page' : undefined} onclick={() => activeMaterialType = 'opportunity'}>Opportunity</button>
      {#each visibleMaterials as material}
        <button
          type="button"
          class:active={activeMaterialType === material.materialType}
          aria-current={activeMaterialType === material.materialType ? 'page' : undefined}
          onclick={() => {
            activeMaterialType = material.materialType;
          }}
        >
          {tabLabel(material)}
        </button>
      {/each}
    </nav>

    <section class="materials-list" aria-label="Application materials">
      {#if activeMaterialType === 'opportunity'}
        <ApplicationOpportunityOverview opportunity={data.opportunity} company={data.company} />
      {/if}
      {#each visibleMaterials as material}
        {@const dataTitle = materialDataTitle(material)}
        <article
          class="material-section"
          hidden={activeMaterialType !== material.materialType}
        >
          <header>
            {#if dataTitle || material.path || material.reviewStatus}
              <div class="material-meta">
                {#if dataTitle}
                  <p class="material-data-title">{dataTitle}</p>
                {/if}
                <p
                  class:current-review={material.reviewStatus === 'reviewed'}
                  class:needs-attention={material.availability === 'needs_attention'}
                  class="material-review-status"
                >
                  {material.availability === 'not_required'
                    ? 'Not required'
                    : material.availability === 'needs_attention'
                      ? 'Needs attention'
                      : material.reviewStatus === 'reviewed'
                        ? 'Current version reviewed'
                        : 'Current version not reviewed'}
                </p>
                {#if material.path}
                  <span>{material.path}</span>
                {/if}
              </div>
            {/if}
            <div class="material-links">
              {#if material.pdfHref}
                <a href={material.pdfHref} target="_blank" rel="noreferrer noopener">
                  <ExternalLink size={15} strokeWidth={2.2} />
                  <span>PDF</span>
                </a>
              {/if}
              <a href={material.href}>
                <ExternalLink size={15} strokeWidth={2.2} />
                <span>Record</span>
              </a>
            </div>
          </header>

          {#if material.pdfHref}
            <div class="pdf-preview">
              <iframe
                src={pdfPreviewHref(material.pdfHref)}
                title={`${material.label} PDF`}
              ></iframe>
            </div>
            {#if material.body}
              <details class="material-source">
                <summary>Text source</summary>
                <div class="markdown-preview compact">
                  {@html renderedMaterialBody(material)}
                </div>
                <pre>{material.body}</pre>
              </details>
            {/if}
          {:else if material.materialType === 'answers' && data.answersEditor.hasSchema}
            <!-- One editor per application: its saves are addressed to the
                 page it was opened on. -->
            {#key value(data.application, 'id')}
              <ApplicationAnswersEditor
                bind:this={answersEditor}
                questions={data.answersEditor.questions}
                locked={data.answersLocked ?? false}
              />
            {/key}
            <details class="material-source">
              <summary>Diagnostic: raw ATS schema and answers</summary>
              <pre>{value(data.application, 'requiredQuestionsJson') || 'No ATS schema stored.'}</pre>
              <pre>{value(data.application, 'requiredAnswersJson') || '{}'}</pre>
            </details>
          {:else if material.body}
            <div class="markdown-preview">
              {@html renderedMaterialBody(material)}
            </div>
            <details class="material-source">
              <summary>Source</summary>
              <pre>{material.body}</pre>
            </details>
          {:else}
            <p class="empty-material">{material.notice || 'No generated text is available for this material yet.'}</p>
          {/if}

          <section class="comment-history" aria-label={`${material.label} comments`}>
            <h3>Comments</h3>
            {#each commentsFor(material.materialType) as comment}
              <article>
                {#if value(comment, 'body')}
                  <p>{value(comment, 'body')}</p>
                {/if}
                <span>{value(comment, 'status') || 'open'} · {dateValue(comment, 'updated_at')}</span>
              </article>
            {:else}
              <p>No comments yet.</p>
            {/each}
          </section>

          <label class="material-comment">
            <span>New comment</span>
            <textarea
              name={`comment:${material.materialType}`}
              form="application-review-form"
              rows="3"
              placeholder={`Comment on ${material.label.toLowerCase()}`}
            ></textarea>
          </label>
        </article>
      {/each}
    </section>
  </div>

	  <aside class="review-sidebar" aria-label="Review">
	    <form use:enhance={afterPendingAnswers}
	      id="application-review-form"
	      method="POST"
	      action="?/addComments"
	      class="review-decision"
	      aria-label="Review decision"
	    >
	      <h2>Decision</h2>
        <div
          class="decision-status"
          class:empty={!canRecordSubmission}
          role="status"
        >
          {#if canRecordSubmission}
            <p class="decision-note">
              <CheckCircle2 size={14} strokeWidth={2.2} />
              <span>
                Approved for submission at
                <time datetime={value(data.application, 'finalApprovalAt')}>
                  {dateValue(data.application, 'finalApprovalAt')}
                </time>
                by {finalApproverLabel}.
              </span>
            </p>
          {/if}
        </div>
        {#if !canApprove && !canRecordSubmission}
          <!-- The server would refuse an approval here, so none is offered. -->
          <p class="decision-explainer">
            {#if applicationStatus === 'submitted'}
              This application has been submitted. Its record is below.
            {:else if wasSubmitted}
              This application is {applicationStatusLabel.toLowerCase()}. Its
              submission record is below.
            {:else}
              Approval is not available while this application is
              {applicationStatusLabel.toLowerCase()}.
            {/if}
          </p>
        {:else if !canRecordSubmission}
          {#if missingRequiredQuestions.length > 0}
            <div class="decision-missing" id="decision-missing-answers" role="group" aria-label="Required answers missing">
              <p>Answer these before approving:</p>
              <ul>
                {#each missingRequiredQuestions as question (question.id)}
                  <li>
                    <button
                      type="button"
                      class="link-button"
                      onclick={() => showAnswer(question.id)}
                    >
                      {question.label || question.id}
                    </button>
                  </li>
                {/each}
              </ul>
            </div>
          {/if}
          <p class="decision-explainer">
            {#if data.liveSubmissionAvailable}
              Approving authorizes sending this application to the employer.
            {:else}
              Approving records that these materials are ready. Nothing is
              sent for you: you submit on the employer's site, then record it
              here.
            {/if}
            {#if !data.liveSubmissionAvailable && applicationUrl}
              <a href={applicationUrl} target="_blank" rel="noreferrer noopener"
                >Open the employer's application page</a
              >
            {/if}
          </p>
          <button
            class="primary-button"
            type="submit"
            formaction="?/approveFinal"
            name="finalSubmissionIntent"
            value="final_submission"
            disabled={missingRequiredQuestions.length > 0}
            aria-describedby={missingRequiredQuestions.length > 0
              ? 'decision-missing-answers'
              : undefined}
          >
            <CheckCircle2 size={16} strokeWidth={2.2} />
            <span>Approve application</span>
          </button>
          <label>
            <span>Approval notes</span>
            <textarea name="approvalNotes" rows="2" placeholder="Notes to keep with this approval"></textarea>
          </label>
        {/if}
        {#if unsavedAnswerNotice}
          <p class="decision-missing" role="alert">
            An answer could not be saved, so the approval was not recorded. Check the
            answers marked "Not saved" and try again.
          </p>
        {/if}
	      <div class="decision-secondary">
	        {#if activeMaterialType !== 'opportunity'}
	        <input name="materialType" type="hidden" value={activeMaterialType} />
        {/if}
	        {#if activeMaterialType !== 'opportunity' && canReopenMaterials}
	        <button class="secondary-button" type="submit" formaction="?/reviewMaterial">
	          <span>Mark material reviewed</span>
	        </button>
        {/if}
        {#if canReopenMaterials}
	        <button class="secondary-button" type="submit" formaction="?/requestTweaks">
	          <span>Request tweaks</span>
	        </button>
        {/if}
        {#if activeMaterialType !== 'opportunity'}
	        <button class="secondary-button" type="submit" formaction="?/addComments">
	          <span>Save comments</span>
	        </button>
        {/if}
	      </div>
	    </form>

      {#if canGeneratePacket && data.preflight.requiresOverride}
        <section class="preflight-review" aria-label="Posting check review">
          <h2>Posting needs your confirmation</h2>
          <p>
            We could not confirm that this posting is still open. Check it
            yourself, then explain what you verified before generating the
            packet.
          </p>
          <form use:enhance method="POST" action="?/generatePacket">
            <label for="preflight-override-reason">
              <span>Reason to override the posting check</span>
              <textarea
                id="preflight-override-reason"
                name="preflightOverrideReason"
                rows="3"
                required
                placeholder="I verified the employer posting is still open."
              ></textarea>
            </label>
            <button class="secondary-button" type="submit">
              <Package size={16} strokeWidth={2.2} />
              <span>{value(data.application, 'packetAssetId') ? 'Regenerate packet' : 'Generate packet'}</span>
            </button>
          </form>
        </section>
      {/if}

	    <div class="review-summary">
	      <dl class="review-facts">
        <div>
          <dt>Status</dt>
          <dd>{value(data.application, 'status') || 'draft'}</dd>
        </div>
        <div>
          <dt>Company</dt>
          <dd>{value(data.company, 'name') || 'Unknown'}</dd>
        </div>
        <div>
          <dt>Apply method</dt>
          <dd>{value(data.application, 'applyMethod') || 'company_site'}</dd>
        </div>
        <div>
          <dt>Due</dt>
          <dd>{dateValue(data.application, 'dueAt') || 'None'}</dd>
        </div>
        <div>
          <dt>Resume</dt>
          <dd>{resumeMaterial?.title || 'None selected'}</dd>
        </div>
        {#if value(data.application, 'notes')}
          <!-- The application's own notes, such as those typed in "Add one
               I already sent". Shown in every status. Plain text; line
               breaks are kept. -->
          <div>
            <dt>Notes</dt>
            <dd class="own-notes">{value(data.application, 'notes')}</dd>
          </div>
        {/if}
      </dl>

      <details class="detail-disclosure">
        <summary>Details</summary>
        <dl class="review-facts">
          {#if value(data.application, 'accountStatus')}
            <div><dt>Account</dt><dd>{value(data.application, 'accountStatus')}</dd></div>
          {/if}
          {#if value(data.application, 'accountLoginIdentity')}
            <div><dt>Login</dt><dd>{value(data.application, 'accountLoginIdentity')}</dd></div>
          {/if}
          {#if value(data.application, 'wardenReference')}
            <div><dt>Warden</dt><dd>{value(data.application, 'wardenReference')}</dd></div>
          {/if}
          {#if value(data.application, 'approvedAt')}
            <div><dt>Approved</dt><dd>{dateValue(data.application, 'approvedAt')}</dd></div>
          {/if}
          {#if value(data.application, 'submittedAt')}
            <div><dt>Submitted</dt><dd>{dateValue(data.application, 'submittedAt')}</dd></div>
          {/if}
          {#if value(data.application, 'submissionEvidenceUrl')}
            <div>
              <dt>Evidence</dt>
              <dd><a href={value(data.application, 'submissionEvidenceUrl')} target="_blank" rel="noreferrer noopener">link</a></dd>
            </div>
          {/if}
          {#if value(data.application, 'packetAssetId')}
            <div><dt>Packet asset</dt><dd class="mono">{value(data.application, 'packetAssetId')}</dd></div>
          {/if}
          {#if value(data.application, 'resumeAssetId')}
            <div><dt>Resume asset</dt><dd class="mono">{value(data.application, 'resumeAssetId')}</dd></div>
          {/if}
          {#if value(data.application, 'coverLetterAssetId')}
            <div><dt>Cover asset</dt><dd class="mono">{value(data.application, 'coverLetterAssetId')}</dd></div>
          {/if}
        </dl>
        <a class="detail-edit-link" href={`/admin/applications/${data.application.id}/edit`}>
          Edit all fields
        </a>
      </details>

	    </div>

  {#if canRecordSubmission}
    <section class="submission-row" aria-label="Submission">
      <form use:enhance method="POST" action="?/recordSubmission" class="submission-panel">
        <h2>
          <Send size={16} strokeWidth={2.2} />
          <span>Record submission</span>
        </h2>
        <p>
          Submit on the employer's site yourself, then record the outcome
          here. Nothing is sent for you.
        </p>
        {#if value(data.application, 'applicationUrl')}
          <p>
            Employer's application page:
            <a
              href={value(data.application, 'applicationUrl')}
              target="_blank"
              rel="noreferrer noopener"
            >
              {value(data.application, 'applicationUrl')}
            </a>
          </p>
        {/if}
        <input type="hidden" name="taskId" value={data.submissionTaskId} />
        <div class="submission-fields">
          <label>
            <span>Method</span>
            <select name="submissionMethod">
              {#each data.submissionOptions.methods as option}
                <option value={option.value} selected={option.value === defaultSubmissionMethod}>
                  {option.label}
                </option>
              {/each}
            </select>
          </label>
          <label>
            <span>Submitted by</span>
            <select name="submittedByRole">
              {#each data.submissionOptions.roles as option}
                <option value={option.value} selected={option.value === defaultSubmittedByRole}>
                  {option.label}
                </option>
              {/each}
            </select>
          </label>
          <label class="wide">
            <span>Evidence URL (confirmation page, email, screenshot)</span>
            <input
              type="url"
              name="submissionEvidenceUrl"
              required
              placeholder="https://…"
            />
          </label>
          <label class="wide">
            <span>Notes</span>
            <textarea name="submissionNotes" rows="2" placeholder="Anything worth remembering about this submission"></textarea>
          </label>
        </div>
        <button class="primary-button" type="submit">
          <Send size={16} strokeWidth={2.2} />
          <span>Mark submitted</span>
        </button>
      </form>

      <form use:enhance method="POST" action="?/reportBlocker" class="submission-panel blocker">
        <h2>
          <AlertTriangle size={16} strokeWidth={2.2} />
          <span>Report blocker</span>
        </h2>
        <p>
          Hit a CAPTCHA, 2FA, or credential wall? Record it — the application
          returns to awaiting review instead of bypassing the gate.
        </p>
        <input type="hidden" name="taskId" value={data.submissionTaskId} />
        <div class="submission-fields">
          <label class="wide">
            <span>Blocker reason</span>
            <textarea name="blockerReason" rows="2" required placeholder="What stopped the submission?"></textarea>
          </label>
          <label>
            <span>Blocker type</span>
            <input type="text" name="blockerType" placeholder="captcha, 2fa, credentials…" />
          </label>
          <label>
            <span>Owner</span>
            <input type="text" name="blockerOwnerRole" placeholder="owner" />
          </label>
          <label class="wide">
            <span>Notes</span>
            <textarea name="blockerNotes" rows="2" placeholder="Extra context for whoever picks this up"></textarea>
          </label>
        </div>
        <button class="secondary-button warning" type="submit">
          <AlertTriangle size={16} strokeWidth={2.2} />
          <span>Report blocker</span>
        </button>
      </form>
    </section>
  {/if}

  {#if outcomeOptions.length > 0}
    <section class="submission-row" aria-label="Outcome">
      {#key applicationStatus}
      <form
        use:enhance={recordingOutcome}
        method="POST"
        action="?/recordOutcome"
        class="submission-panel"
      >
        <h2>
          <CheckCircle2 size={16} strokeWidth={2.2} />
          <span>Record outcome</span>
        </h2>
        <p>
          Record what happened after you applied. Only the status changes;
          the submission record is kept.
        </p>
        <fieldset class="outcome-choices">
          <legend>What happened</legend>
          {#each outcomeOptions as option (option.value)}
            <label>
              <input
                type="radio"
                name="outcome"
                value={option.value}
                bind:group={chosenOutcome}
                required
              />
              <span>{option.choiceLabel}</span>
            </label>
          {/each}
        </fieldset>
        <div class="submission-fields">
          <label>
            <span>Date</span>
            <input name="outcomeDate" type="date" value={localToday()} max={localToday()} />
          </label>
          <label class="wide">
            <span>Note (optional)</span>
            <textarea name="outcomeNote" rows="2" maxlength="500" placeholder="Kept with the record of this change"></textarea>
          </label>
        </div>
        {#if chosenOutcomeOption?.closes}
          <!-- Rejected and withdrawn end the application: one explicit
               confirmation before it is recorded. -->
          <label class="outcome-confirm">
            <input name="confirmOutcome" type="checkbox" required />
            <span>
              This ends the application. Its open follow-up tasks are closed
              and it cannot be reopened from here.
            </span>
          </label>
        {/if}
        {#if outcomeRefused}
          <p class="outcome-refused" role="alert">{outcomeRefused}</p>
        {/if}
        <button class="primary-button" type="submit" disabled={outcomePending}>
          <span>
            {chosenOutcomeOption
              ? `Record as ${chosenOutcomeOption.label.toLowerCase()}`
              : 'Record outcome'}
          </span>
        </button>
      </form>
      {/key}
    </section>
  {/if}

  {#if wasSubmitted}
    <section class="submission-summary" aria-label="Submission record">
      <h2>
        <CheckCircle2 size={16} strokeWidth={2.2} />
        <span>Submitted</span>
      </h2>
      <dl>
        <div>
          <dt>When</dt>
          <dd>{dateValue(data.application, 'submittedAt') || 'Unknown'}</dd>
        </div>
        <div>
          <dt>Method</dt>
          <dd>{value(data.application, 'submissionMethod') || 'Unknown'}</dd>
        </div>
        <div>
          <dt>By</dt>
          <dd>{value(data.application, 'submittedByRole') || 'Unknown'}</dd>
        </div>
        <div>
          <dt>Evidence</dt>
          <dd>
            {#if value(data.application, 'submissionEvidenceUrl')}
              <a href={value(data.application, 'submissionEvidenceUrl')} rel="noreferrer" target="_blank">
                {value(data.application, 'submissionEvidenceUrl')}
              </a>
            {:else}
              None recorded
            {/if}
          </dd>
        </div>
        {#if value(data.application, 'submissionNotes')}
          <div class="wide">
            <dt>Notes</dt>
            <dd>{value(data.application, 'submissionNotes')}</dd>
          </div>
        {/if}
      </dl>
    </section>
  {/if}

  {#if recordedOutcomes.length > 0}
    <section class="submission-summary" aria-label="Recorded outcomes">
      <h2><span>What happened next</span></h2>
      <ol class="outcome-history">
        {#each recordedOutcomes as outcome (outcome.status)}
          <li>
            <p>
              <strong>{outcome.label}</strong>
              {#if outcome.occurredOn}
                <time datetime={outcome.occurredOn}>{dayLabel(outcome.occurredOn)}</time>
              {/if}
            </p>
            {#if outcome.note}
              <p class="outcome-note">{outcome.note}</p>
            {/if}
          </li>
        {/each}
      </ol>
    </section>
  {/if}
  </aside>
</section>

<style>
  .application-review-page {
    display: grid;
    gap: 18px;
    color: var(--smrt-color-on-surface);
  }

  .application-review-page.is-split {
    grid-template-columns: minmax(0, 1fr) clamp(300px, 30vw, 380px);
    column-gap: 22px;
    align-items: start;
  }

  .application-review-page.is-split > .review-header {
    grid-column: 1 / -1;
  }

  .application-review-page.is-split > .review-main {
    grid-column: 1;
    min-width: 0;
  }

  .application-review-page.is-split > .review-sidebar {
    grid-column: 2;
  }

  .review-main {
    display: grid;
    gap: 14px;
    align-content: start;
  }

  .review-sidebar {
    position: sticky;
    top: 16px;
    align-self: start;
    display: grid;
    gap: 14px;
  }

  .review-summary {
    display: grid;
    gap: 14px;
    padding: 14px;
    border: 1px solid var(--smrt-color-outline-variant);
    border-radius: 10px;
    background: var(--smrt-color-surface-container-low);
  }

  .preflight-review {
    display: grid;
    gap: 10px;
    padding: 14px;
    border: 1px solid var(--smrt-color-warning);
    border-radius: 10px;
    background: var(--smrt-color-warning-container);
    color: var(--smrt-color-on-warning-container);
  }

  .preflight-review h2,
  .preflight-review p {
    margin: 0;
  }

  .preflight-review h2 {
    font: var(--smrt-typography-title-medium-font);
  }

  .preflight-review p {
    font: var(--smrt-typography-body-small-font);
  }

  .preflight-review form,
  .preflight-review label {
    display: grid;
    gap: 7px;
  }

  .preflight-review textarea {
    width: 100%;
    resize: vertical;
  }

  .review-facts {
    display: grid;
    gap: 10px;
    margin: 0;
  }

  .review-facts > div {
    display: grid;
    grid-template-columns: minmax(92px, max-content) minmax(0, 1fr);
    gap: 4px 14px;
    align-items: baseline;
  }

  .review-facts dt {
    color: var(--smrt-color-on-surface-variant);
    font: 800 11px/1.4 var(--smrt-font-family-mono, monospace);
    text-transform: uppercase;
  }

  .review-facts dd {
    min-width: 0;
    margin: 0;
    color: var(--smrt-color-on-surface);
    font: var(--smrt-typography-body-medium-font);
    overflow-wrap: anywhere;
  }

  .detail-disclosure {
    margin-top: 8px;
    border-top: 1px solid var(--smrt-color-outline-variant);
    padding-top: 8px;
  }

  .detail-disclosure summary {
    cursor: pointer;
    font-size: 0.82rem;
    font-weight: 700;
    color: var(--smrt-color-on-surface-variant);
  }

  .detail-disclosure .review-facts {
    margin-top: 8px;
  }

  .detail-disclosure .mono {
    font-family: ui-monospace, monospace;
    font-size: 0.74rem;
  }

  .detail-edit-link {
    display: inline-block;
    margin-top: 8px;
    font-size: 0.8rem;
    font-weight: 700;
    color: var(--smrt-color-primary);
    text-decoration: none;
  }

  .review-header {
    display: flex;
    align-items: start;
    justify-content: space-between;
    gap: 18px;
  }

  .review-header h1 {
    margin: 0;
    color: var(--smrt-color-on-surface);
    font: var(--smrt-typography-headline-medium-font);
    line-height: 1.05;
  }

  .secondary-action,
  .material-section header a {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    color: var(--smrt-color-primary);
    font-weight: 800;
    text-decoration: none;
  }

  .secondary-action {
    min-height: 36px;
    padding: 0 12px;
    border: 1px solid var(--smrt-color-outline-variant);
    border-radius: 6px;
    background: var(--smrt-color-surface);
  }

  h3 {
    color: var(--smrt-color-on-surface-variant);
    font: 800 11px/1.2 var(--smrt-font-family-mono, monospace);
    text-transform: uppercase;
  }

  .materials-list {
    display: grid;
    gap: 16px;
  }

  .review-decision {
    display: grid;
    gap: 10px;
    padding: 14px;
    border: 1px solid var(--smrt-color-outline-variant);
    border-radius: 8px;
    background: var(--smrt-color-surface-container-low);
  }

  .review-decision h2 {
    margin: 0;
    font: var(--smrt-typography-title-medium-font);
  }

  .decision-status.empty {
    position: absolute;
  }

  .review-decision label {
    display: grid;
    gap: 5px;
    min-width: 0;
    color: var(--smrt-color-on-surface);
    font-weight: 800;
  }

  .review-decision label span {
    color: var(--smrt-color-on-surface-variant);
    font: 800 11px/1.2 var(--smrt-font-family-mono, monospace);
    text-transform: uppercase;
  }

  .decision-secondary {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    padding-top: 10px;
    border-top: 1px solid var(--smrt-color-outline-variant);
  }

  .decision-secondary .secondary-button {
    flex: 1 1 auto;
    min-height: 40px;
    padding: 0 12px;
    font-weight: 600;
  }

  .review-decision > .primary-button {
    min-height: 44px;
  }

  .review-decision > .primary-button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .decision-explainer {
    margin: 0;
    color: var(--smrt-color-on-surface-variant);
    font: var(--smrt-typography-body-small-font);
  }

  .decision-explainer a {
    display: block;
    margin-top: 4px;
    font-weight: 700;
  }

  .decision-missing {
    padding: 10px 12px;
    border: 1px solid var(--smrt-color-error);
    border-radius: 6px;
    font: var(--smrt-typography-body-small-font);
  }

  .decision-missing p {
    margin: 0 0 4px;
    font-weight: 700;
  }

  .decision-missing ul {
    margin: 0;
    padding-left: 18px;
    display: grid;
    gap: 4px;
  }

  .link-button {
    padding: 0;
    border: 0;
    background: none;
    color: var(--smrt-color-primary);
    font: inherit;
    text-align: left;
    text-decoration: underline;
    cursor: pointer;
    overflow-wrap: anywhere;
  }

  .review-decision .decision-note {
    display: flex;
    gap: 6px;
    margin: 0;
    color: var(--smrt-color-on-surface-variant);
    font-size: 12px;
    line-height: 1.35;
  }

  .material-tabs button {
    color: var(--smrt-color-on-surface-variant);
    font: 800 11px/1.2 var(--smrt-font-family-mono, monospace);
    text-transform: uppercase;
  }

  .material-tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    border-bottom: 1px solid var(--smrt-color-outline-variant);
  }

  .material-tabs button {
    min-height: 36px;
    margin-bottom: -1px;
    padding: 0 10px;
    border: 0;
    border-bottom: 3px solid transparent;
    background: transparent;
    color: var(--smrt-color-on-surface-variant);
  }

  .material-tabs button.active {
    border-bottom-color: var(--smrt-color-primary);
    color: var(--smrt-color-on-surface);
  }

  .material-section {
    display: grid;
    gap: 12px;
    padding-bottom: 16px;
    border-bottom: 1px solid var(--smrt-color-outline-variant);
  }

  .material-section[hidden] {
    display: none;
  }

  .material-section header {
    display: flex;
    align-items: start;
    justify-content: space-between;
    gap: 12px;
  }

  .material-meta {
    display: grid;
    min-width: 0;
    gap: 4px;
  }

  .material-review-status {
    margin: 0;
    color: var(--smrt-color-on-surface-variant);
    font: var(--smrt-typography-label-small-font);
  }

  .material-review-status.current-review {
    color: var(--smrt-color-primary);
  }

  .material-review-status.needs-attention {
    color: var(--smrt-color-error);
  }

  .material-data-title {
    margin: 0;
    color: var(--smrt-color-on-surface);
    font: var(--smrt-typography-title-medium-font);
    font-weight: 800;
    overflow-wrap: anywhere;
  }

  .material-section header span {
    color: var(--smrt-color-on-surface-variant);
    font-size: 12px;
  }

  .material-links {
    display: flex;
    flex: 0 0 auto;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 10px;
  }

  .pdf-preview {
    height: min(78vh, 860px);
    min-height: 620px;
    overflow: hidden;
    border: 1px solid var(--smrt-color-outline-variant);
    border-radius: 8px;
    background: var(--smrt-color-surface);
  }

  .pdf-preview iframe {
    display: block;
    width: 100%;
    height: 100%;
    border: 0;
    background: var(--smrt-color-surface);
  }

  .markdown-preview {
    max-height: 460px;
    margin: 0;
    overflow: auto;
    padding: 14px;
    border: 1px solid var(--smrt-color-outline-variant);
    border-radius: 8px;
    background: var(--smrt-color-surface);
    color: var(--smrt-color-on-surface);
    font: var(--smrt-typography-body-medium-font);
    line-height: 1.58;
  }

  .markdown-preview :global(*) {
    max-width: 100%;
  }

  .markdown-preview :global(:first-child) {
    margin-top: 0;
  }

  .markdown-preview :global(:last-child) {
    margin-bottom: 0;
  }

  .markdown-preview.compact {
    max-height: 260px;
  }

  .markdown-preview :global(h1),
  .markdown-preview :global(h2),
  .markdown-preview :global(h3),
  .markdown-preview :global(h4),
  .markdown-preview :global(h5),
  .markdown-preview :global(h6) {
    margin: 18px 0 8px;
    color: var(--smrt-color-on-surface);
    font-weight: 800;
    line-height: 1.2;
  }

  .markdown-preview :global(h1) {
    font: var(--smrt-typography-headline-medium-font);
  }

  .markdown-preview :global(h2) {
    font: var(--smrt-typography-title-large-font);
  }

  .markdown-preview :global(h3),
  .markdown-preview :global(h4),
  .markdown-preview :global(h5),
  .markdown-preview :global(h6) {
    font: var(--smrt-typography-title-medium-font);
  }

  .markdown-preview :global(p),
  .markdown-preview :global(ul),
  .markdown-preview :global(ol),
  .markdown-preview :global(blockquote),
  .markdown-preview :global(pre) {
    margin: 0 0 12px;
  }

  .markdown-preview :global(ul),
  .markdown-preview :global(ol) {
    padding-left: 22px;
  }

  .markdown-preview :global(li + li) {
    margin-top: 5px;
  }

  .markdown-preview :global(a) {
    color: var(--smrt-color-primary);
    font-weight: 750;
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  .markdown-preview :global(code) {
    padding: 1px 4px;
    border-radius: 4px;
    background: var(--smrt-color-surface-container-high);
    font-family: var(--smrt-font-family-mono, monospace);
    font-size: 0.92em;
  }

  .markdown-preview :global(pre) {
    overflow: auto;
    padding: 12px;
    border: 1px solid var(--smrt-color-outline-variant);
    border-radius: 6px;
    background: var(--smrt-color-surface-container-low);
  }

  .markdown-preview :global(pre code) {
    padding: 0;
    background: transparent;
    white-space: pre;
  }

  .markdown-preview :global(blockquote) {
    padding-left: 12px;
    border-left: 3px solid var(--smrt-color-outline-variant);
    color: var(--smrt-color-on-surface-variant);
  }

  .markdown-preview :global(hr) {
    margin: 16px 0;
    border: 0;
    border-top: 1px solid var(--smrt-color-outline-variant);
  }

  .material-source {
    display: grid;
    gap: 8px;
  }

  .material-source summary {
    cursor: pointer;
    color: var(--smrt-color-on-surface-variant);
    font: 800 11px/1.2 var(--smrt-font-family-mono, monospace);
    text-transform: uppercase;
  }

  .material-source pre {
    max-height: 320px;
    margin: 0;
    overflow: auto;
    padding: 14px;
    border: 1px solid var(--smrt-color-outline-variant);
    border-radius: 8px;
    background: var(--smrt-color-surface);
    color: var(--smrt-color-on-surface);
    font: 13px/1.5 var(--smrt-font-family-mono, monospace);
    white-space: pre-wrap;
  }

  .empty-material,
  .comment-history p {
    margin: 0;
    color: var(--smrt-color-on-surface-variant);
    line-height: 1.45;
  }

  .comment-history {
    display: grid;
    gap: 8px;
  }

  .comment-history article {
    display: grid;
    gap: 4px;
    padding: 10px;
    border-left: 3px solid var(--smrt-color-primary);
    background: var(--smrt-color-surface);
  }

  .comment-history article span {
    color: var(--smrt-color-on-surface-variant);
    font-size: 12px;
  }

  .material-comment,
  .review-decision label {
    display: grid;
    gap: 6px;
    color: var(--smrt-color-on-surface);
    font-weight: 800;
  }

  .material-comment span {
    font-size: 12px;
  }

  textarea {
    width: 100%;
    border: 1px solid var(--smrt-color-outline-variant);
    border-radius: 6px;
    background: var(--smrt-color-surface);
    color: var(--smrt-color-on-surface);
    font: inherit;
    padding: 9px 10px;
    resize: vertical;
  }

  .primary-button,
  .secondary-button {
    display: inline-flex;
    min-height: 38px;
    align-items: center;
    justify-content: center;
    gap: 8px;
    border-radius: 6px;
    font-weight: 800;
  }

  .primary-button {
    border: 1px solid var(--smrt-color-primary);
    background: var(--smrt-color-primary);
    color: var(--smrt-color-on-primary);
  }

  .secondary-button {
    border: 1px solid var(--smrt-color-outline-variant);
    background: var(--smrt-color-surface);
    color: var(--smrt-color-on-surface);
  }

  .secondary-button.warning {
    border-color: var(--smrt-color-warning);
    color: var(--smrt-color-on-warning-container);
  }

  .header-actions {
    min-width: 0;
    max-width: 100%;
    display: flex;
    flex: 0 0 auto;
    flex-wrap: wrap;
    gap: 8px;
  }

  .header-actions .secondary-action {
    border: 1px solid var(--smrt-color-outline-variant);
    border-radius: 6px;
    background: var(--smrt-color-surface);
    min-height: 36px;
    padding: 0 12px;
    font: inherit;
    font-weight: 800;
  }

  .submission-row {
    display: grid;
    gap: 14px;
  }

  .submission-panel {
    display: grid;
    gap: 10px;
    align-content: start;
    padding: 14px;
    border: 1px solid var(--smrt-color-outline-variant);
    border-radius: 8px;
    background: var(--smrt-color-surface-container-low);
  }

  .outcome-choices {
    border: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 6px 16px;
    margin: 0;
    min-width: 0;
    padding: 0;
  }

  .outcome-choices legend {
    color: var(--smrt-color-on-surface-variant);
    font: 800 11px/1.2 var(--smrt-font-family-mono, monospace);
    margin-bottom: 6px;
    padding: 0;
    text-transform: uppercase;
  }

  .outcome-choices label,
  .outcome-confirm {
    align-items: center;
    display: flex;
    gap: 8px;
    min-height: 44px;
  }

  .outcome-confirm {
    align-items: flex-start;
    font-size: 13px;
    line-height: 1.4;
    min-height: 0;
  }

  .outcome-confirm input {
    margin-top: 3px;
  }

  .submission-panel > p.outcome-refused {
    color: var(--smrt-color-error);
    font-size: 13px;
  }

  .submission-panel.blocker {
    border-color: var(--smrt-color-warning);
  }

  .submission-panel h2,
  .submission-summary h2 {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    font: var(--smrt-typography-title-medium-font);
  }

  .submission-panel > p {
    margin: 0;
    color: var(--smrt-color-on-surface-variant);
    font-size: 12px;
    line-height: 1.4;
  }

  .submission-fields {
    display: grid;
    gap: 10px;
  }

  .submission-fields label {
    display: grid;
    gap: 5px;
    min-width: 0;
    color: var(--smrt-color-on-surface);
    font-weight: 800;
  }

  .submission-fields label.wide {
    grid-column: 1 / -1;
  }

  .submission-fields span {
    color: var(--smrt-color-on-surface-variant);
    font: 800 11px/1.2 var(--smrt-font-family-mono, monospace);
    text-transform: uppercase;
  }

  .submission-fields select,
  .submission-fields input {
    width: 100%;
    min-height: 36px;
    border: 1px solid var(--smrt-color-outline-variant);
    border-radius: 6px;
    background: var(--smrt-color-surface);
    color: var(--smrt-color-on-surface);
    font: inherit;
    padding: 0 10px;
  }

  .submission-panel .primary-button,
  .submission-panel .secondary-button {
    justify-self: start;
    padding: 0 14px;
  }

  .submission-summary {
    display: grid;
    gap: 10px;
    padding: 14px;
    border: 1px solid var(--smrt-color-success);
    border-radius: 8px;
    background: var(--smrt-color-success-container);
  }

  .submission-summary dl {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    gap: 10px;
    margin: 0;
  }

  .submission-summary dl div {
    display: grid;
    gap: 3px;
  }

  .submission-summary dl div.wide {
    grid-column: 1 / -1;
  }

  .review-facts dd.own-notes {
    overflow-wrap: anywhere;
    white-space: pre-line;
  }

  .outcome-history {
    display: grid;
    gap: 0.6rem;
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .outcome-history p {
    margin: 0;
    overflow-wrap: anywhere;
  }

  .outcome-history time {
    color: var(--smrt-color-on-surface-variant);
    margin-left: 0.4rem;
  }

  .outcome-history .outcome-note {
    white-space: pre-line;
  }

  .submission-summary dt {
    color: var(--smrt-color-on-surface-variant);
    font: 800 11px/1.2 var(--smrt-font-family-mono, monospace);
    text-transform: uppercase;
  }

  .submission-summary dd {
    margin: 0;
    overflow-wrap: anywhere;
  }

  @media (max-width: 768px) {
    .review-header {
      flex-direction: column;
    }

    .review-header > div {
      min-width: 0;
      max-width: 100%;
      overflow-wrap: anywhere;
    }
  }

  @media (max-width: 1024px) {
    .application-review-page.is-split {
      grid-template-columns: 1fr;
    }

    .application-review-page.is-split > .review-main,
    .application-review-page.is-split > .review-sidebar {
      grid-column: 1;
    }

    .review-sidebar {
      position: static;
    }

    .pdf-preview {
      min-height: 520px;
    }
  }
</style>
