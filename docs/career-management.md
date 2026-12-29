# Resume content management

`/admin/career` displays the active workspace profile's canonical resume through
the same `loadAdminResumeSource` resolver used by resume generation. The overview
shows short editable previews of summary/contact, grouped skills, positions,
projects, responsibilities, achievements, other experience and education. It does not select a
different profile, publish or regenerate PDFs, or call an AI provider on load.

Tap a preview card to edit that exact existing record. The form replaces the
preview in the same card position; Save and Cancel return the preview. One editor
opens at a time. Unsaved changes are protected when closing,
switching records, changing disclosure or navigating. Failed saves preserve the
draft; successful saves refresh the preview and return focus to the card. Profile
summary/contact, experience summary/URL, project name/summary/URL, achievement and
responsibility text, education, other roles, contact links, and skill category/group
labels are editable. Each record has its own save form. Dates, relationships,
ordering, memberships, and adding/removing records remain available through the
section's detailed management link. Existing generated resumes remain unchanged
until explicitly regenerated through **Preview & PDFs** at `/admin/resume`.

The eye control beside each section reveals loaded entries omitted by canonical
assembly. It changes the view only; it does not alter inclusion. Related projects
and bullets use lightweight disclosures. Membership uses stable canonical keys or
native record IDs; bullets rendered anywhere count as included once. Education and
other roles share the canonical assembler's exact predicates. Ambiguous identity,
unavailable canonical relationships and bounded incomplete reads are labeled
unavailable rather than hidden. Excluded skill memberships link to existing detailed
inclusion controls. Counts describe loaded entries, not an invented total.

An experience and an other-experience entry are separate records with separate
switches. Switching an experience off also leaves out an other-experience entry
for the same role at the same company (compared without regard to case, spacing
or punctuation), so the role does not stay on the resume through the second
record. The entry's own switch is not changed: it comes back when the experience
is shown again, and it stays while another shown experience has that role and
company. The editor marks such an entry as left out, says why, and still offers
the entry's own switch. An entry whose role or company is worded differently is
not matched and has to be hidden on its own. Matching evidence reads
other-experience entries by their own switch only and does not apply this rule.

The server resolves identity from the authenticated request, rechecks native
`workflow.profile.manage` permission and the active owned profile immediately
before a write, and reads the target record again with the tenant/user/profile
tuple. Submitted ownership, profile selectors, relationships, preferences,
publication, and artifact fields cannot change through these forms. Private editor
records carry record IDs, fixed editable fields and read-only presentation metadata; foreign records are
excluded even if an adapter ignores its query predicate. Unsafe stored links are
never rendered as clickable links, and new link values accept HTTP, HTTPS or mailto.

## Agent surfaces

Everything the career pages edit is also reachable through the `iolaus` CLI
(`iolaus experiences list`, `iolaus achievements create '<json>'`, …
discovered from `/api/_resources`), the `/api/<slug>` REST routes and the
generated MCP tools (`experience_update`, `achievement_delete`, …). Those
surfaces apply the same owner predicate as these pages — a hosted owner sees
and changes only records carrying their own tenant, user and selected profile
— and run the same write side effect (published-résumé cache invalidation and
the canonical PDF refresh). The profile record itself accepts only the career
editor's fields through agents. The per-class field contract is in
`docs/employment-workflows.md` ("Career Model Agent Path") and the status of
every capability in `docs/surface-parity.md`.

Focused regressions live in `career-management.spec.ts`, `career-presentation.spec.ts`,
`resume-canonical-membership.spec.ts`, `resume-data.spec.ts`, `CareerResume.spec.ts`,
and `career-route.spec.ts`. Browser validation uses isolated fictional owner data
to verify real edits and reload persistence, ownership denial, and desktop/mobile
light/dark rendering without changing the user's profile or generated assets.
