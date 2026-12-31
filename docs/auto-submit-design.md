# ATS auto-submit — design

Status: **dry-run implementation landed; live submission remains blocked**.
This is the agreed spec for the application-flow P4 work. It governs a feature
that submits real applications to real employers, so the safety section is
normative, not advisory.

## Flow

```
Approve ─► canAutoSubmit?
            │
   ┌────────┴─────────┐
  yes                 no / unsupported ATS
   │                   │
 enqueue ATS submit    "Pending submission" (submitting)
 job (worker, API)     + submit_application task
   │                   │  (Hermes — a facilitated user type — or you)
 success → submitted    └─► submitted  /  can't → manual_submission
 hard-fail → manual_submission
 missing answers → awaiting_user + answer-collection CTA  ◄─┐
                                                            │
        user answers (via chat/email agent) ───────────────┘
                       └─► re-evaluate → auto-submit
```

Known-ATS submission is an **HTTP API call, not browser automation** — Greenhouse
and Ashby accept applications via documented POST endpoints. So the
Iolaus **worker** performs the submit for supported ATSes; the browser
path (Hermes) is only the fallback for unsupported flows.

## Authorization & safety (normative)

- **Final approval is the per-application human authorization.** It is a
  dedicated, authenticated record (`final_submission`, timestamp, and user),
  separate from material review and human-readable approval notes. Generic
  admin/API/MCP updates cannot write it. The packaged CLI is a client of those
  same authenticated API routes, so it cannot bypass that guard. Auto-submit
  changes *who executes*, not *whether it was authorized*.
- **Material review is not submission authority.** Each review record is bound
  to an artifact fingerprint; a regenerated or changed artifact is shown as not
  reviewed until it is reviewed again. Final approval persists a separate
  snapshot of every current material fingerprint; automatic submission fails
  closed if any material no longer matches it. At execution, it also compares
  the selected resume's freshly read PDF SHA-256 against that snapshot before
  a payload is built. This verification is read-only: it never repairs or
  replaces a missing application-owned artifact. A matching completed
  final-approval audit is also required before downstream submission work can
  proceed.
- **Conservative eligibility.** When unsure, fall back — never guess.
- **Never fabricate answers.** A required question with no known answer routes to
  the answer-collection CTA, never an invented value.
- **Never bypass** CAPTCHA, 2FA, or bot-detection → `manual_submission`.
- **Evidence or it didn't happen.** Mark `submitted` only with captured evidence
  (ATS confirmation id / response). No optimistic status.
- **Idempotent.** Never submit twice; an already-submitted/attempted application
  is never re-sent.

## `canAutoSubmit` predicate

All must hold, else route to CTA / Pending / manual:
1. `applyMethod`/`applyUrl` resolves to a **supported ATS** (reuse
   `detectJobBoard()`).
2. **All required ATS questions answered** (requires the fetched form schema —
   see below).
3. **No account/login/2FA** needed (`accountStatus ∈ {none_needed, active,
   logged_in}`).
4. A **resume artifact exists** (PDF on S3).
5. **Feature flag on** and not already submitted.
6. A dedicated **final application approval** is present and its saved material
   fingerprint snapshot still matches the current packet, resume, cover letter,
   and answers, with a matching completed approval audit record.

## Outcome → status (uses the P3 statuses)

| Situation | Status |
| --- | --- |
| eligible, enqueued | `submitting` ("Pending submission") |
| worker POST success + evidence | `submitted` |
| **missing required answers** | `awaiting_user` + answer-collection CTA |
| CAPTCHA / 2FA / account / unsupported & Hermes can't | `manual_submission` |
| unsupported ATS, Hermes can try | `submitting` + `submit_application` task |

`manual_submission` is reserved for genuine blockers — **missing answers are not a
dead-end**, they are a collection loop (below).

## Answer-collection CTA (decision #2)

When a required ATS question has no answer:
- Application → `awaiting_user`; create a **`collect_application_answers`** task
  (new task type) listing the unanswered questions.
- An **agent surfaces it as a CTA over chat or email**, collects the answers,
  writes them to the application's `requiredAnswersJson`, and the flow **re-evaluates
  and proceeds** — no manual hand-off for a merely-missing answer.
- Changing answers, question schema, apply URL, resolved ATS URL, or any selected
  material invalidates final approval. The user must review and take the
  dedicated final-approval action again.

## ATS mechanics (pin exact endpoints at build time, do not hardcode)

- **Greenhouse (first):** read the job's question schema (Job Board API), then POST
  a multipart application (identity fields, resume file, custom answers mapped by
  the fetched field ids).
- **Ashby (dry-run landed):** Ashby has **no** unauthenticated public form-schema
  API — the public posting API carries metadata only, and the documented
  `jobPosting.info` form definition requires the employer's API key. The
  required-question schema is instead read from the hosted board, the same
  unauthenticated data their frontend renders the form from: first the posting
  page's embedded SSR payload (`GET jobs.ashbyhq.com/{board}/{jobId}` →
  `window.__appData.posting.applicationForm.formDefinition`), and, because
  Ashby stopped embedding the form there in late 2026, otherwise the query the
  board page sends itself (`POST jobs.ashbyhq.com/api/non-user-graphql`,
  `ApiJobPosting` → `jobPosting.applicationForm.sections[].fieldEntries[]`)
  with the smallest selection that yields each visible field's path, title,
  type and required flag. That endpoint is undocumented, so any failure
  degrades to an application without a question schema. Payload
  shape mirrors Greenhouse; `submit()` is a guarded stub (live endpoint + wire
  format unpinned — a live-blocker).
- **Lever (dry-run landed):** like Ashby, Lever's public postings API
  (`api.lever.co/v0/postings/{site}/{id}?mode=json`) is unauthenticated but
  metadata-only — it does not expose the application questions. The
  required-question schema is parsed from the rendered apply page
  (`GET jobs.lever.co/{site}/{jobId}/apply`): each
  `<li class="application-question …">` block yields one field (label, a
  `<span class="required">` marker, and the wire `name`, incl.
  `surveysResponses[<id>][responses][fieldN]` for custom questions). The parser
  segments by the block start marker, not `</li>` (checkbox blocks nest their
  own `<li>`s). This HTML parse is more brittle than Greenhouse/Ashby — any
  structural change degrades to a safe parse miss → manual fallback. `submit()`
  is a guarded stub (live endpoint + wire format unpinned — a live-blocker).
- **Schema pre-fetch belongs in packet generation:** fetch the ATS form schema
  when building the packet and persist the required-question list, so the
  "all answers present" check is real and missing answers surface *during review*.

## Architecture

- New worker job `auto_submit_application` (smrt-jobs), enqueued on Approve when
  eligible.
- An `ats/` submitter module, one adapter per ATS behind a common
  `submit(application) -> {ok, evidenceUrl} | {ineligible|failed, reason}`.
- Reuses `detectJobBoard`, the S3 resume, and `recordApplicationSubmission`
  (already does evidence + approval validation + the `submitted` transition).

## Rollout (staged)

1. **Both flags off by default** — fully dark. With neither `AUTO_SUBMIT_ENABLED`
   nor `AUTO_SUBMIT_DRY_RUN` set, auto-submit is dormant and the lifecycle is
   unchanged (no auto-enqueue, no status changes).
2. **Dry-run is opt-in** (`AUTO_SUBMIT_DRY_RUN=true`, `AUTO_SUBMIT_ENABLED` still
   off): do everything except the final POST; persist the exact payload as an
   `AgentRun` for inspection. Proves the field-mapping without sending. (How many
   dry-runs before going live is an operational call, not a design constant.)
3. **Live** requires `AUTO_SUBMIT_ENABLED=true` (and the live-blockers below).
4. **Greenhouse first** (decision #3), then **Ashby**, then **Lever** — all
   certified for dry-run today; live submission remains gated for all three.

## Scope boundaries

- **Hermes is a facilitated user type** (an actor role), out of scope for this
  repo's PRs. We only produce the `submitting` state + `submit_application` task;
  Hermes (or you) consumes it. (Decision #4.)
- Browser-based submission (Hermes) is not implemented here.

## P4 implementation notes (first slice)

The first slice (Greenhouse, dry-run only) landed with these decisions; the
items flagged **(live-blocker)** must be settled before `AUTO_SUBMIT_ENABLED` is
ever turned on. It ships fully dark: both `AUTO_SUBMIT_ENABLED` and
`AUTO_SUBMIT_DRY_RUN` default to false, so an operator opts into dry-run
explicitly.

- **Persisted shape.** `Application.requiredQuestionsJson` holds the whole
  fetched `AtsFormSchema` (ats + board/job ids + questions); structured answers
  live in `Application.requiredAnswersJson` keyed by ATS question id. The legacy
  free-text `requiredAnswers` stays as the human summary.
- **Approval is mandatory.** `canAutoSubmit` requires the dedicated final
  submission marker and a matching material snapshot, independent of status,
  so a manually-enqueued job can never act on an unapproved or changed
  application.
- **Stale-schema guard.** The persisted schema must parse with non-empty
  ats/board/job ids and match the currently-detected ATS, else it is treated as
  absent (re-fetch required).
- **Idempotency.** Three layers: an active-job unique index (no concurrent
  jobs), the `already_submitted` eligibility check, and the material-locked
  post-submission statuses (no re-approval). A completed dry-run job may be
  re-enqueued on re-approval — harmless, as it only records another AgentRun.
- **Answer changes require re-approval.** The structured answer and question
  fields are part of the final material snapshot. Changing either invalidates
  final approval before a submission can proceed.
- **Answer collection is reviewable.** Missing required answers route to the
  collection task, and recorded answer changes return the application to a
  reviewable, not-finally-approved state.
- **Application-approved resume.** Eligibility and the payload resolve only
  the application's selected resume asset (`resumeAssetId`) and preserve the
  stable ATS filename `resume.pdf`. Missing or unreadable selected assets fail
  closed; a global published resume is never substituted after approval.

## Reusable candidate answers (profile seeding + answer library)

The candidate profile stores verified contact/identity facts (legal name
components, email, phone, location, canonical LinkedIn/GitHub URLs, and a
work-authorization preference) and a private `CandidateAnswer` library holds
answers the user chose to keep, or short answers the editor remembers by
default (see "What is remembered" below).

- **Seeding happens when the schema is fetched**, during packet generation:
  known profile facts and reusable answers fill the application's missing
  `requiredAnswersJson` entries so the user never re-types known contact data.
- **Conservative mapping only.** Profile facts map by exact normalized
  question-label match against a fixed alias table (first/last/full name,
  email, phone, location, work authorization, LinkedIn, GitHub); library
  answers match by the exact normalized label saved with them. Label
  normalization percent-encodes all punctuation, including suffixes, so labels
  that differ in any symbol never collide. A blank LinkedIn or GitHub profile
  field falls back to the profile's link records (the links the résumé header
  shows), and only to a link whose host is that provider's. No fuzzy matching, no inference: unknown or
  role-specific questions stay unanswered and become the only collection
  prompts.
  Legacy rows stay compatible by deriving the same canonical key from their
  stored human label; a missing label is never inferred.
- **Precedence.** The application's own stored answer always wins; then an
  explicitly saved reusable answer; then a profile fact. A missing profile
  value seeds nothing. The library is scoped to the same profile whose facts
  seed applications (the `isDefault` profile, else profileKey `default`),
  so facts and reusable answers can never come from different profiles.
- **Eligibility questions across wordings.** A saved answer to a standard
  eligibility question is also offered to other known wordings of the same
  question, from a fixed table in `candidate-answer-eligibility.ts`
  (authorized to work in a named country, currently authorized, eligible to
  work, sponsorship now, sponsorship now or
  in the future, at least 18, over 18, country of residence, country of
  citizenship, passport country). Matching is by whole label, with no keywords
  and no model call. Opposite questions, other countries, other ages and
  other time frames are separate entries, and a question that names no
  country is not in the table. An answer saved under the question's own label
  wins. When two saved wordings of one question disagree, other wordings get
  nothing, and a saved answer to a yes/no question that does not read as a
  plain yes or no counts as a disagreement. Sponsorship wordings with no time
  frame are not in the table. Nothing is offered unless the stored schema
  says what the question takes: a yes/no question takes only a yes or no, a
  choice takes only a value that is one of its recorded options, a text
  field takes the saved value (a yes/no answer as `Yes` or `No`), and a
  question whose input kind is unknown (a Lever question with no recorded
  control, a choice with no recorded options) takes nothing. The Q&A tab
  names the saved question the value came from. A match from another wording
  is only a suggestion: packet generation does not write it to
  `requiredAnswersJson`, the question counts as missing until the user
  accepts the value on that form ("Use this answer" or "Use them all"), and
  accepting it unchanged creates no library row for the new wording.
- **Database identity.** The library's natural key is `(profile_key,
  label_key)`, rather than the framework's generated slug. This preserves
  punctuation-distinct questions such as `C++` and `C#`, while allowing each
  candidate profile to retain its own answer for the same question.
- **Clearing is deletion.** The review editor sends only the fields the user
  edited, so a submitted blank means the user cleared that answer: the
  stored key is removed and re-approval follows like any other answer
  change. Fields that are not submitted at all are ignored, so nothing is
  deleted because a field was not shown or not touched.
- **Revocation.** Saved reusable copies stay removable for their whole life
  ("Stop reusing" in the saved-answers list on the setup page), including after every
  matching application has been submitted — the revoke action is a
  profile-library decision with no application status gate and never writes
  an application.
- **Per-application copies are the audit trail.** Seeding writes the copied
  values onto the specific application's `requiredAnswersJson`; later profile
  or library edits never retroactively mutate an existing application.
- **Controls follow the stored question.** The review page's Q&A tab is the
  primary human editor. Each question is edited with the control its stored
  schema describes: yes/no, a single choice from the form's recorded options,
  an email field, one line of text, or several lines. Adapters record a
  single-choice question's options when the form is fetched (Greenhouse from
  the field's `values`, Lever from the page's radios or select); a choice
  without recorded options, and any type not recognised, is edited as text.
  Ashby option lists are not recorded yet. Yes and no are stored as `Yes` and
  `No`; a choice is stored as the form's own option label. Older free-text
  values are read into that form for display and rewritten only when the user
  next saves the field; a stored value the control cannot show keeps the
  question on text so it stays visible.
- **Answers save per field.** There is no save button: a field is sent when
  the user leaves it or picks a choice, one request at a time, and shows
  saving, saved or not saved. A profile or library suggestion shown on an
  unanswered question is not an answer until the user accepts it. A field
  changed again while its save is on its way is compared with the value
  being saved, so it is sent again when it ends on something else. Saves go
  to the application the editor was opened on; leaving the page waits for
  them and stays when one failed. A locked application shows only its
  recorded answers, never suggestions.
- **What is remembered.** When the editor sends `rememberShort:<questionId>` for a field it showed as remembered by default, a
  short answer (one line of text, email, yes/no) the user changed is saved
  to the private library without being asked, unless a profile fact answers
  that question: a library copy would outrank the profile from then on. The
  same holds for a short answer sent again unchanged, which the editor does
  only after a failed request, when the answer may be stored and its library
  copy not.
  Long text and choices are remembered only when the user asks on that
  field. Callers that do not send that field save to the library only on an
  explicit `reuse:` request, as before. The raw ATS schema stays available
  only as collapsed diagnostic detail.
- **Approval needs every required answer.** The decision panel names the
  required questions still unanswered, links to each, and withholds
  approval; the approval action refuses for the same reason. Where an
  application cannot be sent from here (every form today), the panel says
  the user submits on the employer's site and records it afterwards.
- **Approval semantics are unchanged.** Answers (seeded or typed) are
  approval-scoped material; changing them still clears final approval and the
  user re-approves before submission. The reusable library itself is not
  application material, so saving a reusable answer never invalidates any
  approval.
- **Privacy.** The profile contact fields and the `CandidateAnswer` library are
  excluded from WebMCP and other broad read surfaces (see
  `docs/webmcp-audit.md`).
