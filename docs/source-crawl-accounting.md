# Source crawl accounting

Source crawl reporting is derived from durable attempt rows, not optimistic
in-memory counters. Each provider candidate has one `SourceCrawlItem` natural
key, `(sourceCrawlId, attemptKey)`, and begins with `outcome=pending`.

A pending attempt may finalize exactly once:

| Outcome | Meaning |
| --- | --- |
| `created` | A new opportunity transaction committed and its durable id is recorded. |
| `reused` | An existing durable opportunity was reused without a relist. |
| `relisted` | The candidate resolved through a provider alias or relisting. |
| `duplicate` | Global canonical dedupe selected an already-attributed record. |
| `skipped` | Policy or validation deliberately rejected the candidate. |
| `failed_persistence` | Persistence retries were exhausted without a durable opportunity. |

Terminal outcomes are immutable. Repeating the same finalization is
idempotent; attempting to replace it with another outcome fails. `created`
requires the committed opportunity id, and the existing
`source_crawl_items.opportunity_id` foreign-key guard remains authoritative.
The database also rejects `failed_persistence` rows that carry an opportunity
id. Generic admin, REST, CLI, and MCP resource surfaces expose crawl accounting
as list/get only; only the internal accounting workflow may create or mutate
these records.
Attempt creation locks and rechecks the running parent crawl, so a watchdog
cannot be followed by a new pending item. Failure, timeout, and interruption
terminalize pending items and reconcile aggregates in the same transaction.
Normal success likewise holds the parent lock from final reconciliation
through the terminal parent update. A worker that loses that fence refreshes
and reports the watchdog-owned terminal state as a failed execution instead of
returning success or overwriting it.

Before Opportunity persistence, the crawler durably records the final resolved
identities and the exact intended success outcome (`pending_created`,
`pending_reused`, or `pending_relisted`) bound to the exact Opportunity UUID.
New Opportunity persistence, created-attempt finalization, and aggregate
reconciliation share one parent-locked database transaction. A watchdog either
wins the parent fence before any insert or observes the committed `created`
outcome; it cannot be followed by a late unattributed Opportunity save.
Final detail, root, alias, and external-id identities are retained with the
pending attempt. If the worker disappears after the
Opportunity commit but before terminal accounting, the watchdog resolves those
identities under the parent lock and restores the intended outcome only when
the attributed Opportunity id committed. A later crawl's same-identity record
cannot be credited to the interrupted attempt. An attempt with a recorded
intent that matches multiple Opportunities, or whose recorded intent is not one
recovery understands, fails closed and leaves the crawl retryable instead of
inventing an outcome.

For a posting that already exists, the resolved identities and the intent are
one write: recovery never sees an intent without the identities it matches on.
A within-crawl duplicate records no persistence intent, so it stores its
resolved identities in a write of their own first, as before. A created
posting stores them in the transaction that creates it. Until the intent
commits, an attempt keeps the identities the listing gave it; if the worker
disappears in that window the attempt ends as `failed_persistence` with those
identities, and is credited nothing either way.

A pending attempt that recorded no intent never reached persistence: the
crawler commits an intent before it updates an existing Opportunity, and a
created Opportunity commits in one transaction with its intent and terminal
outcome. Any Opportunity matching such an attempt was therefore persisted by an
earlier crawl, which is the normal case when a board is crawled again. Recovery
credits it nothing and leaves it pending, and the path that ends the crawl
records it as `failed_persistence`. `failed_persistence` therefore means no
durable Opportunity is attributable to the attempt, not that none exists for
the posting. Any new write path must keep recording its intent first.

`skipped` and within-crawl `duplicate` decisions also persist their exact
intended outcome and status before the terminal write. An uncertain write or
worker loss therefore retries or restores that decision instead of silently
reclassifying it as `failed_persistence`. Recovery checks every persisted alias
for ambiguity before restoring any outcome. URL identities are global across
sources, while external ids remain source-scoped; provider JSON that collides
with the accounting-owned recovery envelope is ignored unless the identity
member is an object.

Opportunity dedupe acquires advisory locks for every normalized identity used
by the lookup (final, root, canonical, posting, and discovered URLs plus the
source-scoped external id). Keys are sorted before locking so overlapping alias
sets serialize without deadlocking.

The aggregate invariant is:

```text
attemptCount = terminalCount + pendingCount
terminalCount = created + reused + relisted + duplicate + skipped + failedPersistence
```

`resultCount` mirrors terminal count. `newOpportunityCount`,
`duplicateCount`, and `skippedCount` remain the compatibility-facing counters;
the other outcomes have dedicated fields. A crawl may be declared terminal
only after reconciliation succeeds with `pendingCount=0`.

The counters on a crawl row are rebuilt from its attempt rows, which is a scan
of every attempt of that crawl. A running crawl does that on its first posting
and then at most once every three seconds
(`SOURCE_CRAWL_RECOUNT_INTERVAL_MS`), not on every posting. The recount rides
on a posting's terminal write, so what a running crawl shows lags its rows by a
few seconds while postings keep finishing, and by as long as one posting takes
when a posting is slow or the worker is lost, until the path that ends the
crawl recounts. The terminal outcome of each
attempt is still written under the parent lock, per posting. The counters are
rebuilt at once when a posting fails, when a posting is created, at the end of
the crawl, and by every path that fails, times out or recovers a crawl, so a
crawl that has ended always shows exact counters.

Database migration also builds a plain index on the crawl column
(`idx_source_crawl_items_source_crawl_id`) for the statements that select a
crawl's attempts without an attempt key: the read of pending attempts when a
crawl is re-entered, the terminal updates of a failed, timed-out or reaped
crawl, and the operator repairs. The partial attempt index cannot serve them. `db:migrate` prints one
`Query index <name>: built | rebuilt | already valid` line for each
supplemental index it checks.

Database migration installs a partial unique attempt index so legacy rows with
empty attempt keys remain readable, plus validated outcome vocabulary and
outcome/opportunity-reference constraints. Check both guards with:

```bash
pnpm --filter @willgriffin/iolaus-site db:status
```

That index is the only one on a crawl's attempts, and PostgreSQL uses a partial
index only when a statement's own conditions imply the index's. Every
statement that finds an attempt by crawl and attempt key therefore repeats the
index condition (`NULLIF(BTRIM(attempt_key), '') IS NOT NULL`); without it the
statement reads the whole table. A statement added later that looks an attempt
up the same way must carry it too. The opt-in PostgreSQL accounting spec
checks the plan of each one.

## Board reconciliation and posting freshness

A crawl of a listable board is the only trustworthy signal that a posting is
still listed, so freshness is derived from the crawl rather than from first
discovery. Local SQLite and hosted PostgreSQL both support re-stamping,
revival, and absence accounting. The reconciliation queries return posting
IDs as text for the change feed on both databases.

- Every opportunity a crawl matched or created is re-stamped in one batched
  update: `last_seen_at = now`, `freshness = 'fresh'`, `missed_crawls = 0`,
  `last_missed_at = NULL`. Before this, only the create path stamped
  `last_seen_at`, so it tracked first-seen and every long-lived posting looked
  unseen.
- Every reconcilable opportunity of that source the board did not list counts
  as one consecutive miss: `freshness = 'stale'`, `missed_crawls += 1`,
  `last_missed_at = now`. Listing the posting again resets the counter.
- After three consecutive misses the posting is archived through the existing
  closed-posting transition (`freshness = 'stale'`,
  `human_review_status = 'archived'`, `status = 'archived'`) with
  `archive_reason = 'not_listed'`. Postings are archived, never deleted.
- Archiving a posting also closes every open `review_recommendation` task
  pointing at it, inside the same transaction (issue #434), so no task survives
  against a posting the board has stopped listing. The count is audited as
  `reviewTasksClosed`.
- That archival is an inference, not an owner decision, so it is reversible: if
  a later crawl lists the posting again it is restored to `status = 'found'`,
  `human_review_status = 'needs_input'`, `freshness = 'fresh'`, a cleared
  `archive_reason`, and a zeroed miss counter. Only rows carrying
  `archive_reason = 'not_listed'` are eligible — a posting archived by the owner
  or by the closed-posting preflight leaves that reason empty and is never
  resurrected.
- Only `found` and `recommended` rows participate. A posting carrying an owner
  decision is never re-stamped, missed, or archived.
- The two halves are gated separately, because they need different evidence.
  The re-stamp only needs the crawl to have matched the posting, so it runs for
  every non-dry-run crawl with a source binding — every provider, including one
  truncated by `limit` or carrying an unrelated per-candidate error.
- Absence accounting (miss, stale, archive) needs the crawl to be a complete
  enumeration of the board, so it runs only when *all* of the following hold:
  not a dry run; no crawl error; no unidentifiable board item; no failed
  persistence; no `limit`; at least one candidate; the durable accounting path;
  and a provider
  whose adapter enumerates the complete board in one authoritative response —
  Greenhouse, Ashby, and Lever. Every other adapter returns a capped,
  paginated, or relevance-filtered subset (`WORKDAY_MAX_CANDIDATES`,
  `MICROSOFT_CAREERS_MAX_CANDIDATES`, the 50-item aggregator caps,
  `candidateMatchesSource`), so a live posting is routinely absent from a
  successful crawl of one and absence there is not evidence of delisting.
  A skipped item is a posting the board *did* list, so it must not count as
  absent either. A whole-company board always lists roles the crawl skips as
  irrelevant, so those skips are resolved to their existing opportunity and
  recorded as seen rather than treated as an incomplete crawl — otherwise
  archival would be permanently inert on every real board. The same holds when
  only the per-posting detail fetch fails: the board still listed it, and every
  allowlisted adapter supplies the canonical URL and external id the identity
  lookup matches on — Lever, and Ashby on the SSR path, resolve every detail
  per posting, so treating those as incomplete would make archival inert for
  the whole source. Only a board item carrying no identity at all, an
  unresolved relist alias, or an ambiguous identity match makes the enumeration
  incomplete and suppresses absence accounting. A failed or partial crawl is therefore
  neutral, and a reconciliation failure is reported as a crawl error rather
  than archiving on incomplete evidence.
- Each reconciliation records an `AgentRun`
  (`run_type = 'source_board_reconciliation'`) carrying the source, the source
  crawl id, whether absence was counted, and the seen / refreshed / missed /
  archived / archive-failed counts.
- The re-stamp, the absence accounting, the archive transition and that audit
  are **one transaction** (issue #433). They commit or roll back together: an
  audit failure rolls the archive and the miss counters back, and a mutation
  failure aborts before any audit is committed, so a rolled-back crawl can
  never leave a `completed` audit behind. A rollback is itself recorded, as a
  separate `failed` audit written outside the aborted transaction with
  `rolledBack: true` in its output; the original failure is then rethrown.
- A posting that cannot be archived (a legacy row that fails to persist, see
  issue #431) is archived inside its own savepoint, so it is counted, rolls
  back alone without poisoning the surrounding transaction, does not abort the
  rest of the batch, keeps its miss counter, and stays archivable on the next
  crawl. That outcome commits with status `completed_with_errors`.

## Quarantining one ambiguous pending item

An operator may quarantine one explicitly selected pending item when recovery
cannot prove a terminal persistence intent. An attempt that recorded no intent
no longer needs this: recovery leaves it uncredited and the crawl ends on its
own (see above). Inspection is read-only by default
and returns only bounded identifiers, status, eligibility, and the SHA-256 of
the complete crawl/item before state:

```bash
pnpm --filter @willgriffin/iolaus-site db:quarantine-source-crawl-item -- \
  --crawl-id <exact-crawl-id> --item-id <exact-item-id>
```

The command only permits a parent that is exactly `running`, unfinished, and
has a valid `started_at` at or beyond the application crawl timeout. It fails
closed for active/recent crawls or missing and malformed parent state. It also
refuses terminal items, attributed Opportunities, and statuses that contain a
recoverable success, duplicate, or skipped intent. Applying the plan requires
the exact fingerprint, a verified backup and digest, an operator reason, and an
explicit target. Production also requires the independent
`--allow-production` acknowledgement:

```bash
pnpm --filter @willgriffin/iolaus-site db:quarantine-source-crawl-item -- \
  --apply --target production --allow-production \
  --crawl-id <exact-crawl-id> --item-id <exact-item-id> \
  --reason "durable match is ambiguous and has no persisted intent" \
  --expected-plan-sha256 <plan-sha256> \
  --from <verified-backup-directory> --backup-sha256 <dump-sha256> \
  --recovery-plan-sha256 <attested-source-crawl-plan-sha256>
```

Apply locks the exact parent and item in one transaction, rechecks the stale
parent predicate and full before-state fingerprint, and archives both complete
rows plus repair metadata in `data_repair_audit`. It records only
`outcome=failed_persistence`, `status=persistence_error`, and a null
Opportunity attribution, then rebuilds the parent counters with the canonical
accounting reconciliation primitive. It never guesses `created`, `reused`, or
`relisted`. Repeating the exact applied plan returns the recorded repair result
without another mutation.

`--recovery-plan-sha256` selects a source-crawl recovery plan attested by the
verified backup restore; it proves that the backup is current, restorable, and
bound to the target database. `--expected-plan-sha256` independently binds the
quarantine mutation to the exact selected crawl and item before state.

## Recovering one stale legacy parent crawl

Older crawls can have a nonblank job id but a blank or zero `job_attempt`.
When every item is already terminal, the job failed (or the referenced job was
removed), and the parent was left `running`, the normal watchdog deliberately
fails closed because it cannot prove a positive attempt owner. Do not weaken
the watchdog ownership predicates to clear this state. Inspect the one exact
parent with the dedicated operator command instead. (A crawl that does carry a
positive attempt and whose job row has since been removed is not this case:
see [Crawls whose job row is gone](#crawls-whose-job-row-is-gone).)

```bash
pnpm --filter @willgriffin/iolaus-site db:recover-source-crawl-parent -- \
  --crawl-id <exact-crawl-id>
```

Inspection is read-only and prints only bounded identifiers, counts,
eligibility, and a SHA-256 fingerprint. The fingerprint covers the complete
parent row, the referenced job row (or its absence), and every item row in
deterministic id order. Eligibility requires all of the following:

- the parent is exactly `running`, unfinished, and older than the application
  timeout;
- `job_id` and `source_id` are exact nonblank bindings and `job_attempt` is
  blank or zero;
- no item has `outcome=pending` or a null `terminal_at`;
- the referenced job is absent, or is exactly source/queue/object/method-bound
  to the parent and exactly `failed`.

Before production apply, create a fresh production backup and fully restore it
with the exact crawl selected for separate parent-plan attestation:

```bash
pnpm --filter @willgriffin/iolaus-site db:verify-backup -- \
  --from <backup-directory> --database-url <isolated-local-url> \
  --allow-reset-local \
  --source-crawl-parent-recovery-id <exact-crawl-id>
```

Apply requires both the verified dump digest and that separately attested
parent-plan digest:

```bash
pnpm --filter @willgriffin/iolaus-site db:recover-source-crawl-parent -- \
  --apply --target production --allow-production \
  --crawl-id <exact-crawl-id> --reason "legacy failed job left parent running" \
  --expected-plan-sha256 <live-plan-sha256> \
  --from <verified-backup-directory> --backup-sha256 <dump-sha256> \
  --recovery-plan-sha256 <attested-parent-plan-sha256>
```

Apply takes an advisory transaction lock plus row locks on the exact parent,
referenced job (when present), and every item. It then rechecks the complete
fingerprint and eligibility, archives every complete before row in
`data_repair_audit`, and runs canonical accounting reconciliation. Only after
reconciliation proves `pendingCount=0` does it set the parent to `timed_out`
with an operator reason and finish timestamp. It never changes item outcomes,
assigns an Opportunity, attributes success, or mutates the job. An exact retry
returns the recorded repair result without another mutation.

## Crawls whose job row is gone

Job retention removes finished jobs after its retention window. A job-bound
crawl that was left `running` when its job ended therefore loses the only row
that could vouch for it, and nothing will ever finish it. The watchdog treats
that crawl as orphaned: when it has an exact nonblank `job_id` and `source_id`,
a positive `job_attempt`, no `_smrt_jobs` row with that id, and is older than
the application timeout, the watchdog ends it as `timed_out` like any other
stale crawl, failing its pending attempts and reconciling its counts.

Nothing changes while the job row exists: such a crawl must still match its
job exactly (source, attempt, queue, object type and method), and a pending
job is never matched. The stale deadline applies to every case, so a crawl that
has only just started is never ended for want of a job row. Operator parent
recovery is unchanged and still covers only the blank-or-zero attempt case
above.

## Crawl timing

Every crawl measures where its time goes. The phases are exclusive: time in a
phase that runs inside another is counted once, in the inner one, so the phases
plus `otherMs` add up to `totalMs`.

| Phase | What it covers |
| --- | --- |
| `listing` | Fetching and parsing the board's listing. |
| `resolve` | Resolving a posting's root URL and detail. |
| `accounting` | Crawl-item accounting writes. |
| `identityLookup` | Looking a posting up among stored opportunities: one equality query on `canonical_url` and one on `posting_url` per distinct URL the posting carries, and one on `source_id` and `external_id` per external id. `db:migrate` builds a hash index for each of the three columns (`ensureOpportunityListQueryIndexes`). |
| `identityLocks` | Taking and releasing the per-posting identity locks. |
| `lockSession` | Opening the pinned connection those locks are taken on. |
| `companyDiscovery` | Fetching public pages for a company's website and careers URL. |
| `companyRecord` | Reading and writing the company record. |
| `opportunityWrite` | Writing the opportunity. |
| `analysis` | Ensuring the posting's analysis record and job. |
| `followUp` | Per-posting follow-up after the terminal write. |
| `reconcile` | End-of-crawl board reconciliation. |

Alongside the phases: `listed` (postings the board returned, known before the
first is processed), `processed` (postings the crawl started on), `fetches` and
`fetchMs` (per-posting requests and the summed time to their response headers;
requests can overlap and run inside phases, so this is not a share of the
total), and `counts` of company discoveries.

`accounting` breaks the accounting phase into its steps, for crawls that write
through SQL. Each step is one kind of transaction:

| Step | Transaction |
| --- | --- |
| `create` | Creating the pending attempt. |
| `prepare` | Storing resolved identities on their own, before a within-crawl duplicate. |
| `intent` | Recording the intended outcome with the resolved identities. |
| `terminalIntent` | Recording a duplicate or skipped decision. |
| `finalize` | The terminal write alone. |
| `finalizeRecount` | The terminal write with a recount of the crawl's rows. |
| `created` | A created opportunity with its intent, terminal write and recount. |
| `recover` | Recovering one uncertain attempt after an error. |
| `reconcile` | The recount at the end of the crawl. |

Each step gives `transactions`, `statements` (run inside them), `statementMs`
(time inside those statements) and `ms` (wall time of the transactions). A
transaction costs its statements plus a BEGIN and a COMMIT, so round trips are
`statements + 2 × transactions`, and `ms − statementMs` is what taking a
connection, BEGIN and COMMIT cost. An unchanged posting is three transactions
and six statements: `create`, `intent` and `finalize`. The `created` step counts the
accounting statements only, not the opportunity insert that runs in the same
transaction.

The timing holds counts and durations only. It is returned on the crawl summary
and written to the crawl's `notes` as `timing {…}` when the crawl ends, whether
it completed, failed or was cut off at its time limit. The note is a
measurement: it is written only when `notes` is empty, and a failure to write it
never changes the crawl's outcome. The due-source run prints the same timing
per crawl; see
[self-hosted deployment](self-hosted-deployment.md).

To read the timing of recent crawls of one source:

```sql
SELECT started_at, status, attempt_count, notes
FROM source_crawls
WHERE source_id = '<source id>' AND notes LIKE 'timing %'
ORDER BY started_at DESC
LIMIT 10;
```

## Company discovery within a crawl

When a posting names a company, the crawl may fetch public pages to find that
company's website and careers URL. It does so at most once per company per
crawl:

- A stored company that already has both URLs gets no discovery. Its LinkedIn
  URL is still filled from the posting when missing, and its careers source is
  still ensured from the stored URLs.
- Otherwise the first posting of a company runs discovery, and later postings
  of the same company reuse the result. A company is the one the lookup
  resolves (by company key, then LinkedIn URL, then name) together with the
  company hints the posting carries, so two companies on one board never share
  a result.
- A discovery that came back incomplete, for example because a page did not
  load, is not final: later postings may try again, up to three discoveries per
  company (and set of posting hints) per crawl. After that the crawl reuses
  what it has, even if a later posting's own pages would have answered; the
  next crawl tries again.
- Once a posting has resolved a company and left it complete (both URLs
  stored, its careers source ensured), later postings of the same company in
  that crawl take the company id the crawl already has. They skip the stored
  company lookup, the re-read inside the write fence and the careers-source
  ensure, none of which had anything left to change. The same company means the
  same company key, name and posting hints. A company that is not complete, or
  one the lookup reached by LinkedIn URL or name under a different key, keeps
  the full path for every posting. If the record is changed or removed from
  outside the crawl, later postings in that crawl still use the id.
- Nothing is remembered between crawls. The next crawl starts again, so a
  company that stayed incomplete is retried then.

The timing `counts` say how often each case happened in a crawl:
`companyDiscoveries` (ran and fetched), `companyDiscoveriesReused`,
`companyDiscoveriesSkipped` (the stored company already had both URLs) and
`companyRecordsReused` (the posting took a complete company's id from earlier
in the crawl). Dividing the `companyRecord` phase by the postings that reached
it shows the effect.

### Identity locks within one crawl

Each posting is written while the crawl holds an advisory lock for every one of
its identities. Advisory locks belong to a database session, so they are taken
on a pinned connection, and releasing a pinned session destroys its
connection. A session per posting therefore cost a new connection per posting,
paid by whichever query ran first under the locks.

A crawl on PostgreSQL now opens one lock session, on its first posting that
needs locks, and takes and releases each posting's locks on it:

- Only the lock statements run on that connection: the statement timeout that
  bounds a lock wait, one `pg_advisory_lock` per identity, one
  `pg_advisory_unlock` per identity, and the timeout reset. The posting's own
  reads and writes use the pool as before.
- A session is reused only while its lock state is known. If a lock statement
  fails, an unlock fails, or an unlock does not report the lock released, the
  session is discarded: destroying the connection drops every lock it held.
  The posting's own result, or its own error, stands; the discard is counted
  in `lockSessionsReplaced`. The next posting opens a fresh session.
- A connection that was lost between postings is replaced before use when the
  driver has seen the loss. When it has not, the first statement fails before
  any lock is asked for, and the posting is tried once more on a fresh
  session. A connection that hangs without an error is not detected here; the
  crawl stalls until its caller's time limit.
- The session is held between postings, not across a stall between them.
  After `CRAWL_LOCK_SESSION_IDLE_MS` (five seconds) without a posting taking
  its locks it is released, and the next posting that needs locks opens
  another. A crawl stuck between postings, in a detail fetch or a run of
  skipped postings, therefore keeps no connection, whether or not it ever
  returns to its caller. A crawl stuck inside a posting's locked section
  keeps the session and the locks, as it did before.
- A crawl that ends drops the session at once: a normal end, an error, an
  abort and a time limit it stops for.
- A held session takes one pool connection while the crawl works on others.
  Only as many crawls in one process hold a session as the pool can serve two
  connections each (`crawlLockSessionCapacity`: two with the default pool of
  five, none with a pool under three). A crawl beyond that takes a session
  per posting, as before.
- A dry run, SQLite, and an adapter without pinned sessions are unchanged.

The timing counts `lockSessionsOpened` and `lockSessionsReplaced`, and the
`lockSession` phase holds the time spent taking those sessions from the pool.
A crawl whose postings follow each other within the idle allowance opens one;
a slow board opens more, at most one per posting. Where the pool has no idle connection to
hand over, that time is the cost of opening a connection.

## Deployment monitor

`apps/site/scripts/deployment-monitor.ts` reports aggregate crawl counts and
exits non-zero when its status is `degraded`. It is degraded when any crawl is
stale running, or when a crawl that started in the last 24 hours timed out
(`timedOutRecent`). `timedOut` is the total of timed-out crawls kept for audit;
it is informational and does not change the status, because recovering a
backlog marks each stale crawl timed out and no later crawl can clear those
rows.

A timeout is dated by the crawl's start time, falling back to its finish time
when no start was recorded. The watchdog stamps the finish time as it reaps, so
a crawl recovered from an old backlog is not a new fault. Three writers set
`timed_out`: the watchdog and operator parent recovery, for a crawl that was
abandoned while running, and the crawler itself, for a crawl that was stopped
at a time limit by its caller (the operator due-source run). The last is a
fresh timeout and does degrade the monitor for 24 hours: a source whose board
needs longer than the limit keeps reporting until it is given more time or
crawled in parts. A crawl that fails for any other reason is `failed` and does
not affect the monitor. The query reads only `status`, `started_at` and
`finished_at`, the columns granted to the monitor role.
