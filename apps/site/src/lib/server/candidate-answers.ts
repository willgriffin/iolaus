// Reusable candidate answers: conservative seeding of ATS application forms
// from the private candidate profile facts and the explicitly reusable answer
// library (CandidateAnswer rows saved by the user via "save for reuse").
//
// Safety rules (see issue #356 and docs/auto-submit-design.md):
// - Only stable identity/contact fields map from profile facts, via exact
//   normalized label matches — no fuzzy or substring matching, no invented
//   values. A missing profile value simply leaves the question unanswered.
// - Library answers match only on the exact normalized question label.
// - Every seeded value is copied onto the specific Application's
//   `requiredAnswersJson` and never overwrites an existing answer. A later
//   profile or library edit cannot mutate an application that already holds
//   the copied value.
// - Narrative/role-specific judgment stays per-application: only what the user
//   explicitly saved for reuse is reused.

import { createHash } from 'node:crypto';
import { providerForLink } from '$lib/profile-link-catalog';
import { isAtsFileQuestion, parseAtsFormSchema } from './ats/index.js';
import {
  answerFitsControl,
  atsQuestionEditing,
  canonicalAnswerValue,
  isShortAnswerControl,
  matchingOption,
  yesNoValue,
} from './ats/question-control.js';
import type { AtsFormSchema, AtsQuestionControl } from './ats/types.js';
import { parseRequiredAnswers } from './auto-submit-eligibility.js';
import {
  eligibilityQuestionForLabel,
  eligibilityValueForQuestion,
  eligibilityValueKey,
} from './candidate-answer-eligibility.js';
import type { CandidateOnboardingSubject } from './candidate-onboarding.js';
import { getCollection } from './smrt.js';

function requireCandidateAnswerSubject(
  subject: CandidateOnboardingSubject,
): Required<CandidateOnboardingSubject> {
  const requireId = (value: unknown, label: string) => {
    if (typeof value !== 'string') {
      throw new Error(`A valid candidate ${label} is required.`);
    }
    const id = value.trim();
    if (
      !id ||
      id.length > 160 ||
      [...id].some((character) => character.charCodeAt(0) < 32)
    ) {
      throw new Error(`A valid candidate ${label} is required.`);
    }
    return id;
  };
  return {
    profileId: requireId(subject?.profileId, 'profile ID'),
    tenantId: requireId(subject?.tenantId, 'tenant ID'),
    userId: requireId(subject?.userId, 'user ID'),
  };
}

function candidateAnswerScope(subject: Required<CandidateOnboardingSubject>) {
  return {
    candidateProfileId: subject.profileId,
    ownerUserId: subject.userId,
    tenantId: subject.tenantId,
  };
}

function candidateProfileScope(subject: Required<CandidateOnboardingSubject>) {
  return { ownerUserId: subject.userId, tenantId: subject.tenantId };
}

/** Profile facts that may seed ATS identity/contact questions. */
export interface CandidateProfileFacts {
  firstName: string;
  lastName: string;
  fullName: string;
  email: string;
  phone: string;
  location: string;
  workAuthorization: string;
  linkedinUrl: string;
  githubUrl: string;
}

export type CandidateAnswerSource = 'application' | 'library' | 'profile';

export interface SeededApplicationAnswers {
  /** Final answer map: existing answers preserved, seeds only fill gaps. */
  answers: Record<string, string>;
  /** Where each seeded (non-pre-existing) answer came from. */
  seededFrom: Record<string, CandidateAnswerSource>;
  /**
   * For a library answer taken from another wording of the same eligibility
   * question: the label of the saved question it came from.
   */
  seededFromLabel: Record<string, string>;
}

/** A reusable answer to a canonical eligibility question (#444). */
export interface ReusableEligibilityAnswer {
  /** Label of the saved question the value comes from. */
  label: string;
  value: string;
}

type ProfileFactKey = keyof CandidateProfileFacts;

interface ProfileSeedTarget {
  fact: ProfileFactKey;
  labels: readonly string[];
}

// Conservative alias table: a question label maps to a profile fact only when
// its normalized form equals one of these entries.
const profileSeedTargets: readonly ProfileSeedTarget[] = [
  { fact: 'firstName', labels: ['first name', 'given name'] },
  { fact: 'lastName', labels: ['last name', 'family name', 'surname'] },
  { fact: 'fullName', labels: ['full name', 'name', 'your name'] },
  {
    fact: 'email',
    labels: ['email', 'email address', 'e%2dmail address', 'e mail address'],
  },
  {
    fact: 'phone',
    labels: [
      'phone',
      'phone number',
      'mobile',
      'mobile number',
      'mobile phone',
      'cell',
      'cell phone',
      'telephone',
      'telephone number',
      'primary phone',
      'primary phone number',
    ],
  },
  { fact: 'location', labels: ['location', 'current location'] },
  {
    fact: 'workAuthorization',
    labels: [
      'work authorization',
      'work authorization status',
      'work eligibility',
    ],
  },
  {
    fact: 'linkedinUrl',
    labels: [
      'linkedin',
      'linkedin url',
      'linkedin profile',
      'linkedin profile url',
      'linkedin page',
    ],
  },
  {
    fact: 'githubUrl',
    labels: ['github', 'github url', 'github profile', 'github profile url'],
  },
];

const profileSeedIndex: Map<string, ProfileFactKey> = new Map(
  profileSeedTargets.flatMap((target) =>
    target.labels.map((label) => [label, target.fact]),
  ),
);

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Normalize an ATS question label (or library label) for conservative exact
 * matching. Lowercase and collapse whitespace, then percent-encode every
 * punctuation character so the key is injective: labels that differ in any
 * symbol — including trailing symbols such as "C++" and "C#" — can never
 * collapse into one key and cross-seed each other.
 */
export function normalizeAnswerLabel(label: unknown): string {
  return stringValue(label)
    .toLowerCase()
    .trim()
    .replace(/[^\w\s]/g, (char) => `%${char.charCodeAt(0).toString(16)}`)
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Return a reusable answer's canonical, collision-safe key. The human label
 * is authoritative when present so rows saved before a key-format refinement
 * remain usable without falling back to fuzzy matching. A missing label is
 * never guessed: only then is the stored key retained as-is.
 */
export function reusableAnswerLabelKey(row: Record<string, unknown>): string {
  const label = stringValue(row.label);
  return label ? normalizeAnswerLabel(label) : stringValue(row.labelKey);
}

/**
 * Pick the profile whose facts seed applications: the designated default
 * (isDefault, as set by the profile admin) first, then the canonical
 * 'default' profile key, then the newest active record. Callers pass active
 * profiles newest-first.
 */
export function selectSeedingProfile(
  rows: readonly Record<string, unknown>[],
): Record<string, unknown> | null {
  const active = rows.filter((row) => row.active !== false);
  return (
    active.find((row) => row.isDefault === true) ??
    active.find((row) => stringValue(row.profileKey) === 'default') ??
    active[0] ??
    null
  );
}

/** Extract the seedable identity/contact facts from a CandidateProfile record. */
export function candidateProfileFacts(
  profile: Record<string, unknown>,
): CandidateProfileFacts {
  const firstName = stringValue(profile.firstName);
  const lastName = stringValue(profile.lastName);
  return {
    firstName,
    lastName,
    fullName:
      stringValue(profile.name) ||
      [firstName, lastName].filter(Boolean).join(' '),
    email: stringValue(profile.email),
    phone: stringValue(profile.phone),
    location: stringValue(profile.location),
    workAuthorization: stringValue(profile.workAuthorization),
    linkedinUrl: stringValue(profile.linkedinUrl),
    githubUrl: stringValue(profile.githubUrl),
  };
}

const EMPTY_PROFILE_FACTS: CandidateProfileFacts = {
  firstName: '',
  lastName: '',
  fullName: '',
  email: '',
  phone: '',
  location: '',
  workAuthorization: '',
  linkedinUrl: '',
  githubUrl: '',
};

const LINK_FACT_BY_PROVIDER: Record<string, 'githubUrl' | 'linkedinUrl'> = {
  github: 'githubUrl',
  linkedin: 'linkedinUrl',
};

/**
 * Fill a blank LinkedIn or GitHub fact from the profile's link records, the
 * store the résumé header reads (#438). Only the links that header shows
 * count: the profile's own key, and not hidden from the résumé. A link also
 * counts only when its host is that provider's, so nothing is guessed from a
 * label. The profile's own field wins when it is set, and the first link in
 * the profile's order wins among several.
 */
export function profileFactsWithLinks(
  facts: CandidateProfileFacts,
  links: readonly Record<string, unknown>[],
  profileKey = 'default',
): CandidateProfileFacts {
  const filled = { ...facts };
  const ordered = links
    .filter(
      (link) =>
        link.useOnResume !== false &&
        (stringValue(link.profileKey) || 'default') ===
          (profileKey || 'default'),
    )
    .sort(
      (left, right) =>
        (Number(left.sortOrder) || 0) - (Number(right.sortOrder) || 0) ||
        stringValue(left.id).localeCompare(stringValue(right.id)),
    );
  for (const link of ordered) {
    const href = stringValue(link.href);
    if (!/^https?:\/\//i.test(href)) continue;
    const provider = providerForLink({ href });
    const fact = provider ? LINK_FACT_BY_PROVIDER[provider.id] : undefined;
    if (fact && !filled[fact]) filled[fact] = href;
  }
  return filled;
}

/**
 * The seedable facts of the subject's profile, with link records read only
 * when a link fact is blank on the profile itself.
 */
async function loadCandidateProfileFacts(
  profile: Record<string, unknown> | null,
  scope: Required<CandidateOnboardingSubject>,
): Promise<CandidateProfileFacts> {
  if (!profile) return { ...EMPTY_PROFILE_FACTS };
  const facts = candidateProfileFacts(profile);
  if (facts.linkedinUrl && facts.githubUrl) return facts;
  const links = (await getCollection('CandidateProfileLink')) as unknown as {
    list: (
      options?: Record<string, unknown>,
    ) => Promise<Record<string, unknown>[]>;
  };
  return profileFactsWithLinks(
    facts,
    await links.list({
      limit: 1000,
      orderBy: 'id ASC',
      where: candidateAnswerScope(scope),
    }),
    stringValue(profile.profileKey),
  );
}

/** Map a normalized question label to a profile fact, or null when unmapped. */
export function profileFactForLabel(label: unknown): ProfileFactKey | null {
  return profileSeedIndex.get(normalizeAnswerLabel(label)) ?? null;
}

export interface SeedApplicationAnswersInput {
  schema: AtsFormSchema;
  /** Profile facts for conservative identity/contact mapping. */
  facts: CandidateProfileFacts;
  /**
   * Explicitly reusable library answers keyed by normalized question label
   * (from active CandidateAnswer rows).
   */
  reusableAnswers: Record<string, string>;
  /**
   * Reusable answers keyed by canonical eligibility question, from
   * `eligibilityAnswersFromLibrary`. Offered to another wording of the same
   * question when no answer is saved under the question's own label. Passed
   * only to build editor suggestions, never when writing to an application.
   */
  eligibilityAnswers?: Record<string, ReusableEligibilityAnswer>;
  /**
   * The application's own current answers. These always win: seeding only
   * fills gaps and never rewrites application-specific history.
   */
  existingAnswers: Record<string, string>;
}

/**
 * Pure seed computation for one application's persisted form schema. Answers
 * are only produced for scalar questions; a seed never replaces an existing
 * application answer, and unknown/unmapped questions stay unanswered.
 */
export function seedApplicationAnswers(
  input: SeedApplicationAnswersInput,
): SeededApplicationAnswers {
  const answers: Record<string, string> = { ...input.existingAnswers };
  const seededFrom: Record<string, CandidateAnswerSource> = {};
  const seededFromLabel: Record<string, string> = {};

  for (const question of input.schema.questions) {
    if (isAtsFileQuestion(input.schema.ats, question.type)) continue;
    const questionId = stringValue(question.id);
    if (!questionId || stringValue(answers[questionId])) continue;

    // Explicit reusable answers win over profile aliases: the user saved that
    // value deliberately for this exact question.
    const libraryLabel = normalizeAnswerLabel(question.label);
    const libraryValue = stringValue(input.reusableAnswers[libraryLabel]);
    if (libraryValue) {
      answers[questionId] = libraryValue;
      seededFrom[questionId] = 'library';
      continue;
    }

    // Another wording of the same eligibility question: reuse the saved
    // answer only when this question's type can take it.
    const eligibility = eligibilityQuestionForLabel(question.label);
    const saved = eligibility
      ? input.eligibilityAnswers?.[eligibility.id]
      : undefined;
    if (eligibility && saved) {
      const value = eligibilityValueForQuestion({
        ats: input.schema.ats,
        kind: eligibility.kind,
        question,
        value: saved.value,
      });
      if (value) {
        answers[questionId] = value;
        seededFrom[questionId] = 'library';
        seededFromLabel[questionId] = saved.label;
        continue;
      }
    }

    const fact = profileFactForLabel(question.label);
    if (!fact) continue;
    const factValue =
      fact === 'fullName'
        ? input.facts.fullName
        : stringValue(input.facts[fact]);
    if (!factValue) continue;
    answers[questionId] = factValue;
    seededFrom[questionId] = 'profile';
  }

  return { answers, seededFrom, seededFromLabel };
}

export interface ApplicationSeedSummary {
  seeded: number;
  seededFrom: Record<string, CandidateAnswerSource>;
}

/**
 * Load the default candidate profile facts and active reusable answers, then
 * fill any missing answers on `application.requiredAnswersJson` for the
 * application's persisted form schema. Mutates only that application record's
 * field; the caller persists. Best-effort by construction: with no profile,
 * no schema, or no matches, nothing changes.
 */
export async function seedApplicationAnswersFromCandidateProfile(
  application: Record<string, unknown>,
  subject: CandidateOnboardingSubject,
): Promise<ApplicationSeedSummary> {
  const empty: ApplicationSeedSummary = { seeded: 0, seededFrom: {} };
  const scope = requireCandidateAnswerSubject(subject);
  const schema = parseAtsFormSchema(application.requiredQuestionsJson);
  if (!schema) return empty;

  const profiles = await getCollection('CandidateProfile');
  const profileRecords = (await profiles.list({
    limit: 100,
    orderBy: 'updated_at DESC',
    where: { ...candidateProfileScope(scope), active: true },
  })) as unknown as Record<string, unknown>[];
  const profile =
    profileRecords.find((row) => stringValue(row.id) === scope.profileId) ??
    null;

  const answersCollection = await getCollection('CandidateAnswer');
  const libraryRows =
    ((await answersCollection.list({
      limit: 500,
      orderBy: 'updated_at DESC',
      where: { ...candidateAnswerScope(scope), active: true },
    })) as unknown as Record<string, unknown>[]) ?? [];
  const reusableAnswers = reusableAnswersFromLibrary(libraryRows);

  // No `eligibilityAnswers` here: an answer saved under another wording is
  // only ever a suggestion in the editor. Nothing is recorded on the
  // application until the user accepts it on this form (#444).
  const result = seedApplicationAnswers({
    schema,
    facts: await loadCandidateProfileFacts(profile, scope),
    reusableAnswers,
    existingAnswers: parseRequiredAnswers(application.requiredAnswersJson),
  });

  // Only write when a seed was applied: rewriting identical content (or
  // reformatting the stored JSON) would show up as a spurious application
  // change in the packet-generation concurrency diff.
  if (Object.keys(result.seededFrom).length === 0) {
    return empty;
  }
  application.requiredAnswersJson = JSON.stringify(result.answers);
  return {
    seeded: Object.keys(result.seededFrom).length,
    seededFrom: result.seededFrom,
  };
}

/**
 * Build the reusable-answers lookup keyed by normalized label. Newest row
 * wins, sorted here by (updated_at DESC, id DESC) so the result is
 * deterministic even when the caller's order is unavailable or a concurrent
 * save produced duplicate rows. Handles both Date objects (how SMRT exposes
 * timestamps) and their serialized ISO strings. The persisted human label is
 * normalized when available so legacy key encodings remain compatible without
 * ever matching a different label.
 */
export function reusableAnswersFromLibrary(
  rows: readonly Record<string, unknown>[],
): Record<string, string> {
  const ordered = [...rows].sort((a, b) => {
    const byTime = timestampKey(b.updated_at) - timestampKey(a.updated_at);
    return byTime !== 0
      ? byTime
      : stringValue(b.id).localeCompare(stringValue(a.id));
  });
  const reusable: Record<string, string> = {};
  for (const row of ordered) {
    if (row.active === false) continue;
    const labelKey = reusableAnswerLabelKey(row);
    const value = stringValue(row.value);
    if (labelKey && value && !(labelKey in reusable)) {
      reusable[labelKey] = value;
    }
  }
  return reusable;
}

/**
 * Reusable answers keyed by canonical eligibility question (#444). Each saved
 * label contributes its newest active row, as in `reusableAnswersFromLibrary`.
 * A canonical question is included only when every saved wording of it holds
 * the same answer: when two wordings disagree, the question is left out and
 * other wordings get nothing. A yes/no question counts only values that read
 * as yes or no. Rows with no label are skipped, never guessed from their key.
 */
export function eligibilityAnswersFromLibrary(
  rows: readonly Record<string, unknown>[],
): Record<string, ReusableEligibilityAnswer> {
  const ordered = [...rows].sort((a, b) => {
    const byTime = timestampKey(b.updated_at) - timestampKey(a.updated_at);
    return byTime !== 0
      ? byTime
      : stringValue(b.id).localeCompare(stringValue(a.id));
  });
  const seenLabels = new Set<string>();
  const answers: Record<string, ReusableEligibilityAnswer> = {};
  const valueKeys: Record<string, string> = {};
  const conflicted = new Set<string>();
  for (const row of ordered) {
    if (row.active === false) continue;
    const label = stringValue(row.label);
    const value = stringValue(row.value);
    const labelKey = normalizeAnswerLabel(label);
    if (!labelKey || !value || seenLabels.has(labelKey)) continue;
    seenLabels.add(labelKey);
    const question = eligibilityQuestionForLabel(label);
    if (!question) continue;
    const valueKey = eligibilityValueKey(question.kind, value);
    // A saved answer that does not read as yes or no is a qualified answer:
    // it says the plain one is not safe to offer to other wordings.
    if (!valueKey) {
      conflicted.add(question.id);
      continue;
    }
    if (!(question.id in answers)) {
      answers[question.id] = { label, value };
      valueKeys[question.id] = valueKey;
    } else if (valueKeys[question.id] !== valueKey) {
      conflicted.add(question.id);
    }
  }
  for (const id of conflicted) delete answers[id];
  return answers;
}

function timestampKey(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(stringValue(value));
  return Number.isNaN(parsed) ? 0 : parsed;
}

function oneLine(value: unknown): string {
  return stringValue(value).replace(/\s*\n+\s*/g, ' / ');
}

/**
 * Human-readable rendering of the application's captured answers, derived
 * strictly from application fields (schema + answers + free-text notes). It
 * deliberately never reads the profile or library so the answers material
 * fingerprint cannot be invalidated by a profile/library edit.
 */
export function describeApplicationAnswersBody(
  application: Record<string, unknown>,
): string {
  const lines: string[] = [];
  const instructions = oneLine(application.applicationInstructions);
  if (instructions) lines.push(`Instructions: ${instructions}`);
  const requiredAnswers = oneLine(application.requiredAnswers);
  if (requiredAnswers) lines.push(`Required answers: ${requiredAnswers}`);

  const schema = parseAtsFormSchema(application.requiredQuestionsJson);
  if (schema) {
    const answers = parseRequiredAnswers(application.requiredAnswersJson);
    const scalarQuestions = schema.questions.filter(
      (question) => !isAtsFileQuestion(schema.ats, question.type),
    );
    if (scalarQuestions.length > 0) {
      lines.push(``, `## Application form (${stringValue(schema.ats)})`, ``);
      for (const question of scalarQuestions) {
        const label = oneLine(question.label) || question.id;
        const answer = stringValue(answers[question.id]);
        lines.push(
          answer
            ? `- ${label}: ${oneLine(answer)}`
            : `- ${label}: (unanswered)`,
        );
      }
    }
    const fileQuestions = schema.questions.filter((question) =>
      isAtsFileQuestion(schema.ats, question.type),
    );
    if (fileQuestions.length > 0) {
      lines.push(
        ``,
        `File uploads are handled by the selected application artifacts (e.g. the resume).`,
      );
    }
  }
  // The readable rendering above deliberately omits question ids, types,
  // board/job identity, and raw JSON. The answers material fingerprint is
  // computed from this body, so close that gap with a digest of the exact
  // stored schema and answer payloads: any change to either moves the
  // fingerprint and re-triggers review.
  const digest = createHash('sha256')
    .update(
      `${stringValue(application.requiredQuestionsJson)}\n${stringValue(
        application.requiredAnswersJson,
      )}`,
    )
    .digest('hex');
  lines.push(``, `Answers fingerprint digest: ${digest}`);
  return lines.join('\n');
}

export interface ApplicationAnswersEditorQuestion {
  id: string;
  label: string;
  /** Normalized label key identifying this question in the library. */
  labelKey: string;
  required: boolean;
  answered: boolean;
  /** Current stored value, prefilled into the editor field. */
  value: string;
  /** Where the current value came from, or 'missing' when unanswered. */
  source: CandidateAnswerSource | 'missing';
  /** True when a reusable library answer exists for this question label. */
  inLibrary: boolean;
  /** The library copy's value for this label, '' when absent. */
  libraryValue: string;
  /**
   * When the value shown is a library answer saved under another wording of
   * the same eligibility question: that saved question's label. '' otherwise.
   */
  libraryLabel: string;
  /** True when that library copy matches the value shown for this question. */
  savedForReuse: boolean;
  /**
   * How the question is answered. Follows the stored schema, except that a
   * stored answer the control could not show (prose on a yes/no question, a
   * value outside a choice's options, several lines in a one-line field)
   * keeps the question on multi-line text, so the answer stays visible.
   */
  control: AtsQuestionControl;
  /** Option labels of a choice, in the form's order; empty otherwise. */
  options: string[];
  /** The value stored on this application, '' when none. */
  storedValue: string;
  /**
   * True when the value shown is a profile or library suggestion that is not
   * stored on this application yet. It does not count as an answer until
   * the user saves it.
   */
  suggested: boolean;
  /** True when a changed answer here is remembered without being asked. */
  rememberedByDefault: boolean;
}

export interface ApplicationAnswersEditorState {
  ats: string;
  hasSchema: boolean;
  questions: ApplicationAnswersEditorQuestion[];
  /** Number of active reusable answers in the library. */
  reusableAnswerCount: number;
}

/**
 * The profile key that scopes the reusable answer library: the same profile
 * whose facts seed applications (isDefault, else profileKey 'default', else
 * newest active). Keeping one source of truth prevents identity facts and
 * reusable answers from coming from different profiles.
 */
export async function resolveLibraryProfileKey(
  subject: CandidateOnboardingSubject,
): Promise<string> {
  const scope = requireCandidateAnswerSubject(subject);
  const profiles = (await getCollection('CandidateProfile')) as unknown as {
    list: (
      options?: Record<string, unknown>,
    ) => Promise<Record<string, unknown>[]>;
  };
  const rows = await profiles.list({
    limit: 100,
    orderBy: 'updated_at DESC',
    where: { ...candidateProfileScope(scope), active: true },
  });
  const profile = rows.find((row) => stringValue(row.id) === scope.profileId);
  if (!profile)
    throw new Error('The selected candidate profile is unavailable.');
  return stringValue(profile.profileKey);
}

/**
 * Editor state for the review page's Answers tab: every scalar question of the
 * persisted schema with its current value, source (profile-prefilled,
 * application-specific, missing), and whether the value is already saved for
 * reuse. Reads the profile and library once; this state never feeds material
 * fingerprints.
 */
export async function loadApplicationAnswersEditorState(
  application: Record<string, unknown>,
  subject: CandidateOnboardingSubject,
): Promise<ApplicationAnswersEditorState> {
  const scope = requireCandidateAnswerSubject(subject);
  const schema = parseAtsFormSchema(application.requiredQuestionsJson);
  if (!schema) {
    return { ats: '', hasSchema: false, questions: [], reusableAnswerCount: 0 };
  }

  const profiles = (await getCollection('CandidateProfile')) as unknown as {
    list: (
      options?: Record<string, unknown>,
    ) => Promise<Record<string, unknown>[]>;
  };
  const profileRows = await profiles.list({
    limit: 100,
    orderBy: 'updated_at DESC',
    where: { ...candidateProfileScope(scope), active: true },
  });
  const profile =
    profileRows.find((row) => stringValue(row.id) === scope.profileId) ?? null;

  const answersCollection = (await getCollection(
    'CandidateAnswer',
  )) as unknown as {
    list: (
      options?: Record<string, unknown>,
    ) => Promise<Record<string, unknown>[]>;
  };
  const libraryRows = await answersCollection.list({
    limit: 500,
    orderBy: 'updated_at DESC',
    where: { ...candidateAnswerScope(scope), active: true },
  });
  const reusableAnswers = reusableAnswersFromLibrary(libraryRows);

  const stored = parseRequiredAnswers(application.requiredAnswersJson);
  // What the seeder would fill from a blank slate: this identifies both the
  // provenance of answers packet generation already stored (stored value still
  // equals the seed) and prefilled suggestions for questions it has not
  // stored yet.
  const seed = seedApplicationAnswers({
    schema,
    eligibilityAnswers: eligibilityAnswersFromLibrary(libraryRows),
    facts: await loadCandidateProfileFacts(profile, scope),
    reusableAnswers,
    existingAnswers: {},
  });

  const questions = schema.questions
    .filter((question) => !isAtsFileQuestion(schema.ats, question.type))
    .map((question) => {
      const id = stringValue(question.id);
      const storedValue = stringValue(stored[id]);
      const seededFrom = seed.seededFrom[id];
      const seededValue = stringValue(seed.answers[id]);
      // Packet generation never stores an answer from another wording, so
      // a stored value that equals one was entered on this application.
      const otherWording = stringValue(seed.seededFromLabel[id]);
      const source: CandidateAnswerSource | 'missing' = storedValue
        ? seededFrom && seededValue === storedValue && !otherWording
          ? seededFrom
          : 'application'
        : seededFrom
          ? seededFrom
          : 'missing';
      // A profile/library suggestion for an unanswered question prefills the
      // editor but is not yet part of this application's answer record.
      // "Saved for reuse" is only true when the library copy of this label
      // holds the exact value shown, so the UI never claims a reusable copy
      // exists while the library would seed something different.
      const questionLabelKey = normalizeAnswerLabel(question.label);
      const libraryValue = stringValue(reusableAnswers[questionLabelKey]);
      const inLibrary = Boolean(libraryValue);
      const editing = atsQuestionEditing(schema.ats, question);
      // The value as the control shows it. Stored JSON is never rewritten
      // here: the canonical form is written when the user next saves.
      const raw = storedValue || seededValue;
      const shown = canonicalAnswerValue(schema.ats, question, raw);
      const readable = answerFitsControl(schema.ats, question, shown);
      const control = readable ? editing.control : 'long_text';
      return {
        answered: Boolean(storedValue),
        control,
        id,
        inLibrary,
        label: stringValue(question.label),
        libraryLabel: storedValue ? '' : otherWording,
        labelKey: questionLabelKey,
        libraryValue,
        options: control === 'choice' ? editing.options : [],
        rememberedByDefault:
          isShortAnswerControl(control) && !profileFactForLabel(question.label),
        required: Boolean(question.required),
        savedForReuse:
          inLibrary && Boolean(storedValue) && libraryValue === storedValue,
        source,
        storedValue,
        suggested: !storedValue && Boolean(seededValue),
        value: readable ? shown : raw,
      };
    });

  return {
    ats: stringValue(schema.ats),
    hasSchema: true,
    questions,
    reusableAnswerCount: Object.keys(reusableAnswers).length,
  };
}
