# Iolaus

Iolaus is an open-source, human-assisted job-search application. It keeps your
candidate facts, the opportunities you are tracking and your application
preparation in one place, matches postings against your skills, and exposes the
same workspace through the browser and authenticated agent tools.

**It never submits anything to an employer without your explicit approval.**
Generated materials are drafts for you to review.

Who it is for: job seekers who want a private, reviewable workspace, and
developers who want to self-host or extend one. It is built with
[s-m-r-t](https://github.com/happyvertical/smrt).

## Try it

- **Hosted beta: [jobgeni.us](https://jobgeni.us).** Account sign-in is
  invite-only during the beta; public opportunity search is open to anonymous
  visitors.
- **Self-host:** follow [Install locally](#install-locally) for a private
  single-user install, or
  [docs/self-hosted-deployment.md](docs/self-hosted-deployment.md) for the
  PostgreSQL-backed Kubernetes topology.

## Project

- License: [MIT](LICENSE)
- Help and questions: [SUPPORT.md](SUPPORT.md) (community best-effort; no SLA
  for free or self-hosted use)
- Security reports: [SECURITY.md](SECURITY.md)
- Contributing: [CONTRIBUTING.md](CONTRIBUTING.md) and the
  [Code of Conduct](CODE_OF_CONDUCT.md)

## Install locally

Iolaus defaults to a private, single-user local profile. Its SQLite database,
assets, secrets, process state, backups and exports live in the operating
system's user-owned application-data directory, outside this checkout. Local
background crawling, external workers and paid AI capabilities are off unless
you explicitly enable and configure them.

Requirements: Node 24.18 or newer and pnpm 11.24.0.

```sh
git clone https://github.com/willgriffin/iolaus.git
cd iolaus
pnpm install --frozen-lockfile
pnpm app:install
```

`app:install` builds the application, creates or upgrades its private SQLite
database, starts a loopback-only server, and opens the single-use owner setup
page. It is safe to retry. Operational recovery commands are:

```sh
pnpm app:doctor
pnpm app:stop
pnpm app:recover
pnpm app:start
pnpm app:open
pnpm app:backup
pnpm app:export
pnpm app:import -- /absolute/path/to/export.json
```

Set an absolute `SMRT_DATA_DIR` before the first run only when you want to own
the data location explicitly. `HOST` must remain loopback for the local owner
bootstrap. See [.env.example](.env.example) for self-hosted PostgreSQL and
optional provider settings.

Dependencies resolve from public npm; no private repository token is required.
Optional AI/PDF/crawling features require separately configured providers or
system dependencies. Missing optional providers never block the local install;
features stay disabled and can be diagnosed with `pnpm app:doctor`.

For a PostgreSQL-backed public installation, use the isolated self-hosted
Kubernetes topology and its operator runbook in
[docs/self-hosted-deployment.md](docs/self-hosted-deployment.md). It contains
no live domain, credentials, or deployment values; every production-like
install must use a reviewed private overlay with a released immutable image.

The checked-in candidate data is empty. Never commit candidate information,
credentials, generated resumes, application history or deployment secrets.
See [SECURITY.md](SECURITY.md), [CONTRIBUTING.md](CONTRIBUTING.md) and
[provenance](PROVENANCE.md). See [configuration](docs/configuration.md) for
local and self-hosted identity/authentication setup. License: [MIT](LICENSE).

## Contest demo

For the synthetic, resettable WebMCP demonstration, see the
[judge demo guide](docs/judge-demo.md). The shortest local path is:

```sh
pnpm install --frozen-lockfile
pnpm demo:prepare
```

This uses an isolated demo profile and never transmits an application. Run
`pnpm demo:smoke` for the repeatable authenticated proof and `pnpm demo:reset`
to remove only the marked synthetic profile.

## Matching evaluation

The [offline matching study](docs/matching-evaluation.md) compares structured
retrieval, a pinned text embedding model, and gated reranking on fictional
opportunities and candidate evidence. Run `pnpm --silent matching:evaluate`
with the checked-in vectors, or follow the study's regeneration instructions.

The [posting source decision benchmark](docs/matching-source-decision-evaluation.md)
compares typed preparation with abstention controls on reviewed posting fixtures.
Run it offline with
`pnpm --silent --filter @willgriffin/iolaus-site matching:source-decision-evaluate`.
