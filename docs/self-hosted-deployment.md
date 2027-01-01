# Self-hosted Kubernetes deployment

`deploy/self-hosted/` is an operator-owned Kubernetes topology for the
`self-hosted` s-m-r-t runtime. It deliberately does not contain a live host,
DNS zone, TLS issuer credentials, database URL, asset-storage credentials, or
candidate data. Local and managed-cloud profiles remain separate; do not use
these manifests for either one.

The checked-in topology is intentionally **not directly applicable**. Before
an isolated deployment, create a private operator overlay that replaces the
reserved ingress hostname and issuer, and replaces every image placeholder
with one released Iolaus digest. This prevents an accidental domain claim or a
mutable/unreleased image rollout from source control.

## Required operator-owned resources

Create these resources outside this repository, in the target namespace:

- `Secret/iolaus-runtime`: runtime configuration only, mounted by web and
  worker processes. It must include a unique, non-default `SMRT_APP_ID`, its
  matching dedicated PostgreSQL `DATABASE_URL`, `IOLAUS_PUBLIC_URL`, OIDC
  configuration, S3-compatible asset provider configuration (including
  `RESUME_FILES_CONFIG_JSON`). The shipped self-hosted defaults probe Keycloak
  discovery, an authenticated read-only S3 bucket head, and required
  environment shape; no readiness-module selector is required. Set an explicit
  `SMRT_*_READINESS_MODULE` only to override one of those provider probes. Add
  optional crawler, model, or submit-provider settings only after their
  independent approval and budgeting checks.
- `Secret/iolaus-migration-runtime`: migration-init configuration only. It
  contains the unique `SMRT_APP_ID`, a migration-owner PostgreSQL
  `DATABASE_URL`, and only the S3-compatible configuration required by the
  idempotent resume-asset backfill. It is not mounted by the monitor process
  and must not contain OIDC, crawler, model, or employer-submission values.
- `Secret/iolaus-monitor-runtime`: monitor-process configuration only. It
  contains the same `SMRT_APP_ID` and a distinct, read-only PostgreSQL
  `DATABASE_URL`; it must not contain OIDC, S3, model, crawler, or submission
  configuration. The monitor only projects aggregate `_smrt_jobs` and
  `source_crawls` state, so its role receives `CONNECT`, schema `USAGE`, and
  column-level `SELECT` only: `_smrt_jobs(queue, status)` and
  `source_crawls(status, started_at, finished_at)` (or protected views that
  expose only the documented aggregates). It receives no DDL, DML, ownership,
  role-management, OIDC, asset, crawler, model, or submission privilege.
- `Secret/iolaus-registry`: only when the selected immutable registry image
  requires it.

The self-hosted profile intentionally uses its released default
`s3-compatible` asset provider. Web, migrations, and workers read their
operator-owned external object storage configuration from their scoped runtime
secret; the monitor does not receive asset access. Configure
bucket/encryption/retention and independently verify object backup
and restore before importing any production asset. Do not substitute an
`emptyDir`, an image layer, or source-checkout path.

For private resume imports, also set `IOLAUS_RESUME_IMPORT_STORAGE_JSON` on web
and task-worker runtimes using the separate private import bucket. Follow
[private resume storage](private-resume-storage.md#uploaded-original-recovery-retention):
qualify application quarantine, independent 30-day purge and explicit operator
recovery against the existing Garage. Garage has no bucket versioning or object
lock. The exact cluster HTTP endpoint requires `IOLAUS_RESUME_IMPORT_CLUSTER_GARAGE=1`,
`region: "garage"`, `forcePathStyle: true` and the documented NetworkPolicy;
transport is plaintext within the constrained cluster. Other custom endpoints
require HTTPS. Migrate `resume_import_quarantines` and
`resume_import_recovery_audits` before enabling consumers; preserve both on rollback.
Ingestion source-evidence expiry remains upload+30 days, independently of recovery
retention. Keep generated PDFs on existing `RESUME_FILES_CONFIG_JSON` storage.

The secret is consumed with Kubernetes `secretRef` only. Do not add a
`Secret` manifest, sample token, endpoint, email address, or base64 value to
this repository. `SMRT_APP_ID` and the PostgreSQL database name must satisfy
Iolaus's hosted-database guard: the database must be named after that unique
application identity, not `iolaus`, `iolaus_dev`, or a predecessor database.

The released image runs as UID/GID `10001`; every workload applies
`runAsNonRoot`, drops Linux capabilities, uses the `RuntimeDefault` seccomp
profile, and has a read-only root filesystem. Each process receives only an
ephemeral `/tmp` volume (including Chromium cache paths); workers separately
receive their heartbeat `emptyDir`. No durable data or assets are writable in
the image filesystem. Verify these mounts in the isolated rehearsal by running
the web, a task worker, and the schedule worker under the rendered pod security
context before enabling a provider fixture.

## Workload topology

| Workload | Responsibility | Availability signal |
| --- | --- | --- |
| `iolaus-web` | Authenticated web/API/WebMCP surface | `/health` startup/readiness checks bounded deployed providers; `/live` is process liveness; two rolling replicas |
| `iolaus-task-worker` | Task execution, including provider crawl jobs | TaskRunner imports local classes and claims source-crawl, scheduled-source, intelligence, and approved-submit queues; it never polls schedules; its process heartbeat stays live through its four-minute drain |
| `iolaus-schedule-worker` | Due schedule dispatch; it creates provider-crawl task jobs but does not execute them | Process-local heartbeat probe and 90-second graceful drain |
| `iolaus-queue-provider-monitor` | Read-only aggregate queue and crawl-watchdog check | CronJob failure plus count-only JSON; independent of web health |

Web and task/schedule worker rollouts run `db:migrate` in an init container
using only `iolaus-migration-runtime`. The application's PostgreSQL advisory
lock serializes release migrations. The recurring queue/provider monitor uses
`node --import tsx apps/site/scripts/db-monitor-readiness.mjs` in its existing
init container with that same scoped credential. PostgreSQL startup options
force every readiness connection read-only before app configuration loads.
The command runs the native status implementation in schema-only mode, including
pending SMRT schema, required app guards, matching and public-search metadata.
It admits installed tag foreign keys awaiting legacy-row validation, the
specific pending state ordinary migration tolerates. Source provider and
provenance checks still require validation, as their migrations do. Missing or
malformed guards still fail. Ordinary `db:status` retains strict data-validation checks. Failures expose
only phase and SQLSTATE alongside the existing aggregate status output.
The gate fails closed on schema drift and leaves repair
to the ordinary migration. The monitor process still uses only
`iolaus-monitor-runtime` for its aggregate reads.

The image runs entrypoints from `/app` and pins `tsx` to a runtime-only
TypeScript configuration that resolves deployed `$lib` aliases without relying
on generated SvelteKit output. Runtime configuration is resolved from
`apps/site/smrt.config.js` for both root and site working directories, so
hosted workloads retain their PostgreSQL profile. Use the supported
`pnpm --filter @willgriffin/iolaus-site db:migrate` command; no deployment
specific migration wrapper is required.

For a stopped, operator-controlled upgrade that introduces a new native table
with a NULL-equal conflict index, run `db:migrate -- --maintenance-window`
instead. The explicit flag selects atomic DDL under the migration lock; never
use it for a rolling deployment or as permission to replace an existing index.

The generic topology does not enable SMRT's restricted PostgreSQL deployment
permission contract. A private overlay that enables it must use the offline
qualification sequence in [PostgreSQL deployment permissions](postgres-permissions.md),
including removal of these per-pod migration init containers before restricted
runtime and monitor roles are activated. Do not enable the contract around the
rolling init-container workflow.

The migration prepares normalized Profile and User email keys first, then runs
SMRT's native `backfillLegacyUserProfiles(db)` transaction. That backfill
creates a canonical global `Person` and links each eligible legacy `User` while
preserving the User id and existing data. It creates no OIDC identity, grant,
issuer, or subject mapping. A failure rolls back that upstream transaction and
keeps the workload blocked before serving traffic; rerunning the same
`db:migrate` command is idempotent.

The same locked migration restores the full unique indexes for `users.profile_id`
and the CLI authorization request's `device_code_hash` and `user_code`. It
leaves existing operator-created plain indexes intact, but fails before DDL if
duplicate non-null values or a same-name index of the wrong shape would make
the native contract unsafe to apply.

Worker heartbeat files are held in per-pod `emptyDir` volumes and contain only
worker kind, time, and a ready state. They are not durable application data.
The liveness probe rejects a process whose event loop can no longer refresh its
own heartbeat; pod running status alone is not accepted as worker health.

The monitor emits only queue/status counts and source-crawl aggregates. Its SQL
never selects crawl identifiers, URLs, errors, or payloads; bind its reader role
to protected aggregate-only views where supported, otherwise grant the exact
column-level `SELECT` contract above. It fails on stale running crawls or
a crawl that started in the last 24 hours and timed out; the historical
timed-out total is reported but does not fail it (see
[source crawl accounting](source-crawl-accounting.md#deployment-monitor)).
Alert from the cluster's job-failure
metric and retain its logs under the deployment's normal restricted log policy.
Establish queue-depth and provider-error alert thresholds from the isolated
rehearsal; they are intentionally not guessed in the generic manifest.

## Private overlay and isolated verification

Use a private overlay or the deployment system's protected values mechanism.
It must replace all of the following before an apply:

1. `REPLACE_WITH_RELEASED_IMAGE_DIGEST` with one published
   `ghcr.io/willgriffin/iolaus/site@sha256:<digest>` image. Do not use a tag,
   local framework checkout, or a locally built unpinned image. The
   `Release image` workflow (`.github/workflows/release-image.yml`) builds
   `apps/site/Dockerfile` for each published GitHub release (or a manual dispatch for an existing tag), pushes it to
   GHCR with provenance and SBOM attestations, and records the immutable
   digest in the run's job summary and in a `Container image` section of the
   GitHub release notes. Copy the digest from there, or resolve it with
   `docker buildx imagetools inspect ghcr.io/willgriffin/iolaus/site:<tag>`
   and verify it with
   `gh attestation verify oci://ghcr.io/willgriffin/iolaus/site@sha256:<digest> --repo willgriffin/iolaus`.
2. `iolaus.example.invalid` and `iolaus-self-hosted-cluster-issuer` with the
   isolated environment's host and existing issuer. This is the only path that
   adds a real hostname; it must be reviewed outside this repository.
3. Namespace, registry pull secret, resource sizing, and S3 provider settings
   if the verified target environment requires different values.

Validate repository topology before rendering the private overlay:

```sh
pnpm deploy:self-hosted:check
kubectl kustomize deploy/self-hosted/production
```

Then, from an authorized isolated-cluster context only, validate the rendered
private overlay and wait for each workload separately:

```sh
kubectl apply --dry-run=server -k /private/path/to/iolaus-overlay
kubectl apply -k /private/path/to/iolaus-overlay
kubectl -n <isolated-namespace> rollout status deployment/iolaus-web
kubectl -n <isolated-namespace> rollout status deployment/iolaus-task-worker
kubectl -n <isolated-namespace> rollout status deployment/iolaus-schedule-worker
kubectl -n <isolated-namespace> get jobs -l app.kubernetes.io/component=queue-provider-monitor
```

Run `pnpm --filter @willgriffin/iolaus-site db:status` in a short-lived,
authorized diagnostics pod after migrations. Verify an authenticated web
session, generated APIs and WebMCP inventory separately; the public health
endpoint never proves authentication, permissions, redaction, or worker state.
Restart a worker pod and verify its heartbeat returns before testing a
synthetic, explicitly approved provider-crawl fixture. Restart a web pod and
verify a synthetic non-production asset remains readable from the same
operator-owned object store.

### Parity contract and evidence

Qualify changes locally before review and CI: run the documented workspace
checks, then the exact-image synthetic rehearsal below. `pnpm test` includes
a disposable PostgreSQL 16 regression for batch rollback, resume, and lease
fencing; Docker must be available for that qualification, and no external
database URL is accepted. The CI isolation helper also has local failure-path
regressions; its AppArmor behavior needs an Ubuntu host or guest.

Before building an image, run the deterministic source contract under the
pinned Node and pnpm versions:

```sh
pnpm parity:contract -- --evidence /private/evidence/iolaus-parity.json
```

The command runs the reviewed generated REST/MCP/WebMCP inventory, route
authentication, field-projection, triage/bulk workflow, approval-boundary,
provider-crawl, task/schedule worker, retry/fencing/recovery, heartbeat, and
self-hosted topology scenarios. It writes only exact source and dependency
digests, inventory counts, scenario names, binary observables, and pass/fail
state. Test fixtures are synthetic; the report contains no record bodies,
credentials, URLs, database targets, or asset paths. Inventory drift fails
closed until `apps/site/scripts/deployed-parity-inventory.snapshot.json` is
reviewed and explicitly regenerated with:

```sh
pnpm --filter @willgriffin/iolaus-site exec tsx \
  scripts/deployed-parity-inventory.ts --update
```

The runner discards the caller's database, provider, and credential
environment, creates a temporary home/config/cache boundary, and installs a
deny-by-default outbound network hook for every parity scenario. It removes any
existing destination report before validation begins, so a failed rerun cannot
leave stale passing evidence behind. The approval-boundary scenario directly
exercises refusal behavior for every registered ATS submitter. The only reused
caller cache is Corepack's already-installed, pinned pnpm distribution; network
installation remains denied. Unit scenarios deliberately use the local runtime
with a temporary home so no deployed database or provider can be selected; the
separate topology scenario validates the self-hosted workload profile.
Every scenario also runs beneath an inherited operating-system network
boundary: macOS `sandbox-exec` denies remote IP sockets while retaining local
Unix-domain IPC, and Linux uses an unshared network namespace. The command
fails closed when neither isolation backend is available.

This source-only report is explicitly marked `releaseEligible: false` and
`candidateImageTested: false`. It is a pre-build check, never release evidence.

Pull-request CI also builds the exact checked-out revision without publishing
it and runs the contract against Docker's immutable local `sha256` image ID.
That report proves the built image passed the containerized scenarios and is
uploaded as a secret-free workflow artifact, but remains
`releaseEligible: false`: a local image ID is not a released repository digest.
The `--local-image-id` option exists only for that non-release verification and
rejects tags and mutable references.

The build sets `SMRT_APP_ID=iolaus-build` because SvelteKit imports server
modules during route analysis, including the hosted profile's non-default
identity guard. Omitting it causes the build to stall during those imports.
This synthetic identity exists only in the build stage: the `runner` starts
from `base` and does not inherit it. Deployed workloads must receive their
unique operator-owned `SMRT_APP_ID` through runtime configuration. No build
identity or synthetic database is a production configuration default.

Candidate CI runs this build under a one-shot watchdog. If it is still running
after three minutes, CI records bounded diagnostics only for Node/Vite processes
whose working directory is exactly `/app/apps/site`: a short native backtrace
when `gdb` is available, or `/proc` CPU, RSS, state, and wait-channel fields as
a fallback. It does not read process arguments or environments, inspect
unrelated processes, or change the build's exit status.

Candidate CI first probes the host network namespace isolation prerequisite.
If Ubuntu blocks the user-ID mapping, the ephemeral runner loads an AppArmor
profile permitting user namespaces only for `/usr/bin/unshare`, then repeats
the probe. It does not disable AppArmor or change the global user-namespace
setting; a failed probe still stops the job. This follows the
[Ubuntu per-application profile guidance](https://documentation.ubuntu.com/release-notes/24.04/#unprivileged-user-namespace-restrictions).
Rehearsal failures report a fixed parity stage without forwarding child output;
the artifact upload includes only the two named JSON evidence files.

For pull requests, candidate CI checks out the pull request head revision and
uses that same revision for the image provenance label, evidence assertion, and
artifact name. Pushes use `github.sha`. This exact revision binding is required
because the default pull-request `github.sha` can identify GitHub's synthetic
merge commit rather than the candidate source.

Candidate image builds must set `IOLAUS_SOURCE_REVISION` to the exact
40-character Git revision and `IOLAUS_LOCKFILE_SHA256` to the SHA-256 of
`pnpm-lock.yaml`.
The Dockerfile stores both as OCI labels. For a released candidate, check out
that exact source revision, pull the immutable digest locally without retagging
it, run the same contract, and pass that digest:

```sh
pnpm parity:contract -- \
  --image-ref ghcr.io/willgriffin/iolaus/site@sha256:<64-hex-digest> \
  --evidence /private/evidence/iolaus-parity.json
```

The image argument is accepted only when `docker image inspect` proves that the
local image has the requested repository digest and its two provenance labels
match the current source revision and lockfile digest. Runtime parity scenarios
and the inventory then run from that immutable image with Docker networking
disabled, a read-only root filesystem, dropped capabilities, no-new-privileges,
and a synthetic local runtime environment. The disposable `/tmp` mount allows
the test runner to regenerate derived SMRT artifacts without mutating the
image. The inventory resolves the installed s-m-r-t package versions and
requires them to equal the released, pinned declarations.

`candidateImageTested: true` proves only those explicitly image-executed
scenarios. The topology check remains host-executed with the same sanitized
environment and OS network boundary because the runtime image deliberately
contains no cluster administration tools. Its check record says
`execution.kind: "host"`; candidate-image records say
`execution.kind: "candidate-image"`. Therefore every contract report remains
`releaseEligible: false`: a distinct isolated deployment report must bind the
same digest to actual web, task, schedule, and monitor workloads before any
release or cutover decision.
As a prerequisite for later deployment release evidence, the runner also
fingerprints every tracked source file included by the Docker context and
requires the candidate's bytes to match the clean reviewed checkout exactly.
Host-reviewed code streams the Docker-export TAR archive, verifies every header
checksum and terminating block,
accepts standard PAX `path` metadata and `linkpath` only on link entries,
rejects other or ambiguous PAX metadata, duplicate normalized application paths, and
any link or non-regular entry at a reviewed source path or its ancestors, then
hashes only the raw regular-file bodies. Candidate scenarios keep source and
dependencies read-only, with bounded temporary filesystems only for `/tmp`,
Vite caches, SvelteKit output, SMRT artifacts, and generated type declarations.
The verifier rejects any temporary mount that overlaps tracked source, or whose
image path or ancestors are links or non-directories. pnpm dependency refresh
is disabled so execution cannot attempt an install. `/tmp` retains root-owned
sticky permissions (`1777`) required by application-state custody validation.
It never dereferences a
candidate-controlled path on the host. The candidate inventory is executed
only after those reviewed source bytes match and must match the independently
executed host inventory, including installed pinned s-m-r-t versions.
The report records only already-known digests, versions, and pass/fail facts.
It is not a substitute for checking Kubernetes
`status.containerStatuses[].imageID`. The isolated
rehearsal must prove every web/task/schedule pod reports that same digest,
capture a successful aggregate monitor Job, and execute the synthetic browser
smoke, provider crawl, schedule dispatch, active-job drain, and restart
recovery against the deployed PostgreSQL instance. Record only IDs hashed for
the rehearsal, counts, terminal states, timestamps, and digests. A green web
health endpoint or source contract alone does not satisfy those deployed
checks. Production remains read-only until its separate write checkpoint is
approved.

## Recurring source crawls in shared hosted mode

Shared mode refuses unbound `Source.crawl` jobs ("requires an explicit operator
dispatch") and no hosted runner dispatches operator-bound ones, so the schedule
worker cannot crawl there. Run the operator crawl instead, as a CronJob in the
private overlay (an explicit operator action):

```bash
node --import tsx apps/site/scripts/crawl-due-sources.ts --max 10 --budget-minutes 40
```

It crawls up to `--max` active root sources whose own cadence says they are due
(most overdue first), stops early after the time budget, and advances each
source's `nextCheckAt` (a failed crawl cools down for six hours). Output is counts
only; it exits non-zero when every attempted crawl failed or any timed out. Each
source is bounded to the application crawl timeout (three minutes), the same
limit after which the stale-crawl watchdog and the deployment monitor treat a
crawl as abandoned. A timed-out crawl is aborted and given up to 15 seconds to
stop. A crawl that manages to finish in that time counts as crawled. One that
stops unfinished is recorded as `timed_out` (which the deployment monitor
counts; if that write itself fails, the watchdog ends the row later) and the
run carries on with the remaining due sources, still exiting non-zero at the
end. If it is still running after those 15 seconds, the request cannot be
cancelled and the script exits at once.

The output line also carries a `crawls` array with one entry per crawl, in the
order run: its outcome, the number of postings the board listed (`listed`), how
many the crawl started on (`processed`), the wall time, and that time split by
phase (`phaseMs`, plus `otherMs` for the remainder). A crawl that was cut off at
the limit has an entry too, so a board that never finishes can still be
measured. The entries hold counts and durations only. The same timing is kept
on the crawl's row; see
[Crawl timing](source-crawl-accounting.md#crawl-timing).

Run it with
`concurrencyPolicy: Forbid`, an `activeDeadlineSeconds` above the time budget
plus that per-source limit, the web runtime environment and
labels (egress policy), `IOLAUS_REPO_ROOT`-resolvable working directory `/app`,
and an `emptyDir` at `/app/.cache` (the crawler's spider cache on a read-only
root). Board reconciliation (relisting/closing vanished postings) still needs a
verified workspace subject in shared mode and is reported as an error; new postings
are ingested. Also set `IOLAUS_WORKSPACE_MODE=shared` on the `migrate` init
containers: without it, `db:migrate` registers the private-mode score-refresh schedule
and enables unbound source schedules that fail every run in shared mode. A shared
`db:migrate` disables a score-refresh schedule left over from a private-mode run,
and leaves the `nextCheckAt` this job writes in place.

The five-minute monitor's schema gate performs only read-only checks, avoiding
trigger/view/index DDL that can block public requests. Existing pinned deployment
bases need the monitor init command override when deploying this release; keep
its existing migration-runtime credential and other workloads' migration commands.
The normal release migration reconciles the search index by diff: a
document is rewritten only when the content hash of its public catalog row
changes, only departed documents are deleted, and the generation moves only
when one of those wrote. The source-schedule sync and repair passes skip rows
that already hold their target values.

## Operational safety

Do not enable provider crawling, paid intelligence, or external submission as
part of this topology rollout. Provider configuration and budgets are explicit
deployment inputs, and employer transmission retains the application's human
approval boundary.

For a drain, first stop creating new source work with the application control
described in `docs/employment-workflows.md`, then allow task jobs to reach zero
before scaling the task worker down. The task pod has a 270-second grace period:
its three-minute crawl ceiling and four-minute TaskRunner drain budget ensure a
SIGTERM stops claiming new jobs before Kubernetes can kill active work. Rehearse
that SIGTERM path with a bounded non-production job before rollout. Do not scale
down both worker deployments
as a substitute for a migration or a rollback. Rollback is a traffic and
worker-fleet decision owned by the cutover runbook; this topology neither
changes DNS/TLS nor decommissions a predecessor deployment.

## Resume upload request size

The web image and deployment set `BODY_SIZE_LIMIT=10551296` (10 MiB plus
64 KiB for the multipart envelope). Set the same value when running the built
adapter-node server directly. The ingress permits 11 MiB so a valid upload
reaches the stricter application checks. Resume files remain limited to 10 MiB;
review JSON remains limited to 512 KiB. Do not set an unlimited global body
size. PDF extraction has additional runtime requirements in
[resume-upload.md](resume-upload.md).

## Public catalog failures

The public catalog answers a failed dependency (its read connection, or the
shared request budget) with a bare `503` and no detail in the response. The
cause is written to the web process's error output as one JSON line:

```json
{"event":"public_catalog.unavailable","where":"page","status":503,"errors":["DatabaseError","Error"],"codes":["CERT_HAS_EXPIRED","DATABASE_ERROR"],"messageCodes":[],"repeatsSinceLastLine":0}
```

`errors` are the error class names, outermost first, and `codes` are the error
codes they carry. `messageCodes` holds up to four codes that a message names as
`code=…`, for drivers that fold the underlying code into the text. Nothing else
from a message is logged, because driver messages can carry hosts, user names
and connection strings. The same cause is printed at
most once a minute; `repeatsSinceLastLine` counts the failures in between.
A page or JSON API request refused with `429` is logged as its own line, naming the surface and
the limit that refused it (`shared_budget`, `request_guard` or
`location_lookup`), at most once a minute per surface and limit:

```json
{"event":"public_catalog.refused","where":"page","limit":"shared_budget","repeatsSinceLastLine":0}
```

It holds no address, query or user detail. Other `4xx` answers are not logged.
A signed-in visitor does not spend the shared anonymous budget when opening a
catalog page. The JSON API, the sitemap and the MCP app always do, and so do
"load more" and the filter counts on the search page, so those can still be
refused for a signed-in visitor.

If the catalog's read connection verifies the database certificate against a
pinned CA file, that file has to be replaced when the database's CA rotates,
and the web process restarted so new connections load it. An expired or
replaced CA shows up here as a certificate code.

## Health check failures

`/health` answers `503` when the runtime readiness check does not pass within
its limit or the resume cache prime has not settled. The reason is written as
one JSON line, at most once a minute per reason:

```json
{"event":"health.not_ready","reason":"probe_timed_out","totalMs":5003,"startMs":3,"probeMs":5000,"notReady":[],"repeatsSinceLastLine":0}
```

`reason` is `start_timed_out` or `start_failed` (making sure the runtime has
started), `not_started`, `probe_timed_out` or `probe_failed` (probing the
dependencies), `not_ready` (the probe answered, with the components that are
not ready in `notReady`), or `prime_not_settled`. `startMs` and `probeMs` are
how long each step took; `probeMs` is `null` when the probe was not reached.
The line holds no host, connection string or error text. The response and the
limits are unchanged.

## Opportunity page timing

Opportunity list and detail pages load their per-row context (applications,
assessments, eligibility, screening and review state) through one read budget:
at most four database reads in flight for a page load, out of a hosted
process's pool of five. To see where a page's time goes, the web process writes
one line a minute for list pages and one for detail pages:

```json
{"event":"opportunity_context.timing","page":"list","rows":100,"totalMs":0,"capacity":4,"peakInFlight":4,"reads":{"applications":0,"assessmentProjections":0},"loadsSinceLastLine":0}
```

`reads` gives the milliseconds each of the thirteen reads took, by name;
`loadsSinceLastLine` counts the page loads that were not printed. The line
carries durations and counts only.
