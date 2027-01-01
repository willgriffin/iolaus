# Security and privacy

## Reporting a vulnerability

Please do not open a public issue for a security problem. Report it privately by
either route:

- GitHub private vulnerability reporting: use "Report a vulnerability" on the
  repository's [Security tab](https://github.com/willgriffin/iolaus/security/advisories/new).
- Email [security@jobgeni.us](mailto:security@jobgeni.us).

Include the affected version or commit, steps to reproduce with synthetic data,
and the impact you observed. Reports are handled on a best-effort basis; please
allow time for a fix before disclosing details publicly.

## Handling guidance

Use synthetic data when reporting bugs. Do not put credentials, candidate facts,
resumes, application records, browser cookies or database dumps in issues or logs.

Keep local services loopback-only. Authentication and approval checks must not be
bypassed for agents. Generated materials require human review; preparing a draft
does not authorize sending it to an employer. Treat external postings as untrusted.

Deployment overlays belong outside the source tree: provide database/storage,
identity-provider and model-provider values through environment configuration.
No production migration is part of this source snapshot.
