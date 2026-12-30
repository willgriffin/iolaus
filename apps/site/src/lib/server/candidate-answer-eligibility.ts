// Canonical eligibility questions and their known wordings (#444).
//
// Employers word the same standard eligibility question differently, so a
// reusable answer saved under one wording would not match the next form by
// label alone. This table groups wordings that ask the same thing, so one
// saved answer can be offered for all of them.
//
// Rules the table keeps:
// - Whole labels only. A label belongs to a group when its key equals one of
//   the group's wordings; nothing is matched by keyword or pattern.
// - A wording joins a group only when the same answer is correct for it. The
//   opposite polarity ("authorized to work" against "requires sponsorship"),
//   another country, another age and another time frame ("now" against "now
//   or in the future") are separate groups or are left out.
// - Questions that name no country are left out: their answer depends on
//   where the job is.
// - An unknown wording stays unanswered.

import {
  answerFitsControl,
  atsQuestionEditing,
  matchingOption,
  yesNoValue,
} from './ats/question-control.js';
import type { AtsFormQuestion } from './ats/types.js';

export type EligibilityAnswerKind = 'text' | 'yes_no';

export interface EligibilityQuestion {
  /** Stable group id, e.g. `work_authorized:us`. */
  id: string;
  kind: EligibilityAnswerKind;
}

interface EligibilityGroup extends EligibilityQuestion {
  wordings: readonly string[];
}

/**
 * Key for whole-label matching against the table: lowercase, with every run
 * of characters other than ASCII letters and digits read as one space. A
 * label with letters outside ASCII has no key. Only
 * used for this table; the library keeps its own exact label keys.
 */
export function eligibilityLabelKey(label: unknown): string {
  // Words in another script cannot be read by this table, and dropping them
  // could drop a qualifier: such a label matches nothing.
  if (typeof label === 'string' && /[^\P{L}a-zA-Z]/u.test(label)) return '';
  return (typeof label === 'string' ? label : '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Countries a question may name, each with the names forms use for it, written
// as they follow "in" ("in the United States", "in Canada").
const COUNTRIES: readonly { code: string; names: readonly string[] }[] = [
  { code: 'au', names: ['Australia'] },
  { code: 'ca', names: ['Canada'] },
  { code: 'de', names: ['Germany'] },
  { code: 'ie', names: ['Ireland', 'the Republic of Ireland'] },
  { code: 'in', names: ['India'] },
  { code: 'nl', names: ['the Netherlands'] },
  {
    code: 'gb',
    names: ['the United Kingdom', 'the UK', 'the U.K.'],
  },
  {
    code: 'us',
    names: [
      'the United States',
      'the United States of America',
      'the US',
      'the U.S.',
      'the USA',
      'the U.S.A.',
    ],
  },
];

const COUNTRY_GROUPS: readonly {
  id: string;
  kind: EligibilityAnswerKind;
  templates: readonly string[];
}[] = [
  {
    id: 'work_authorized',
    kind: 'yes_no',
    templates: [
      'Are you authorized to work in {country}',
      'Are you legally authorized to work in {country}',
      'Are you legally entitled to work in {country}',
      'Do you have the right to work in {country}',
      'Do you have the legal right to work in {country}',
    ],
  },
  {
    // "Currently" is a time frame of its own: someone whose permit starts
    // later answers it differently from the untimed question.
    id: 'work_authorized_currently',
    kind: 'yes_no',
    templates: [
      'Are you currently authorized to work in {country}',
      'Are you currently legally authorized to work in {country}',
    ],
  },
  {
    // "Eligible" can be read as able to obtain a status not yet held, so it
    // is kept apart from "authorized".
    id: 'work_eligible',
    kind: 'yes_no',
    templates: [
      'Are you eligible to work in {country}',
      'Are you legally eligible to work in {country}',
    ],
  },
  {
    id: 'sponsorship_now_or_future',
    kind: 'yes_no',
    templates: [
      'Will you now or in the future require sponsorship to work in {country}',
      'Will you now or in the future require visa sponsorship to work in {country}',
      'Will you now or in the future require employer sponsorship to work in {country}',
      'Will you now or in the future require sponsorship for employment visa status in {country}',
      'Do you now or will you in the future require sponsorship to work in {country}',
      'Do you now or will you in the future require visa sponsorship to work in {country}',
    ],
  },
  {
    id: 'sponsorship_now',
    kind: 'yes_no',
    templates: [
      // "Do you require sponsorship…" with no time frame is left out: some
      // forms mean now, others now or later, and the answers can differ.
      'Do you currently require sponsorship to work in {country}',
      'Do you currently require visa sponsorship to work in {country}',
    ],
  },
];

const PLAIN_GROUPS: readonly EligibilityGroup[] = [
  {
    id: 'age_at_least_18',
    kind: 'yes_no',
    wordings: [
      'Are you at least 18 years of age',
      'Are you at least 18 years old',
      'Are you 18 years of age or older',
      'Are you 18 years or older',
      'Are you 18 or older',
    ],
  },
  {
    // "Over 18" is kept apart from "at least 18": the answers differ for a
    // candidate who is exactly 18.
    id: 'age_over_18',
    kind: 'yes_no',
    wordings: ['Are you over 18', 'Are you over the age of 18'],
  },
  {
    id: 'country_of_residence',
    kind: 'text',
    wordings: [
      'Country of residence',
      'Current country of residence',
      'What is your country of residence',
      'What is your current country of residence',
      'Which country do you currently reside in',
      'What country do you currently reside in',
      'In which country do you currently reside',
      'Which country do you live in',
      'What country do you live in',
      'In which country do you live',
    ],
  },
  {
    id: 'country_of_citizenship',
    kind: 'text',
    wordings: [
      'Country of citizenship',
      'What is your country of citizenship',
      'Which country are you a citizen of',
      'What country are you a citizen of',
    ],
  },
  {
    id: 'passport_country',
    kind: 'text',
    wordings: [
      'Passport country',
      'Country of passport',
      'Passport issuing country',
      'Which country issued your passport',
      'What country issued your passport',
    ],
  },
];

function spellings(wording: string): string[] {
  return wording.includes('authorized')
    ? [wording, wording.replace(/authorized/g, 'authorised')]
    : [wording];
}

function buildIndex(): Map<string, EligibilityQuestion> {
  const groups: EligibilityGroup[] = [...PLAIN_GROUPS];
  for (const group of COUNTRY_GROUPS) {
    for (const country of COUNTRIES) {
      groups.push({
        id: `${group.id}:${country.code}`,
        kind: group.kind,
        wordings: group.templates.flatMap((template) =>
          country.names.map((name) => template.replace('{country}', name)),
        ),
      });
    }
  }
  const index = new Map<string, EligibilityQuestion>();
  for (const group of groups) {
    for (const wording of group.wordings.flatMap(spellings)) {
      const key = eligibilityLabelKey(wording);
      const existing = index.get(key);
      if (existing && existing.id !== group.id) {
        throw new Error(
          `Eligibility wording "${wording}" is in ${existing.id} and ${group.id}.`,
        );
      }
      index.set(key, { id: group.id, kind: group.kind });
    }
  }
  return index;
}

const ELIGIBILITY_INDEX = buildIndex();

/** The canonical eligibility question a label asks, or null when unknown. */
export function eligibilityQuestionForLabel(
  label: unknown,
): EligibilityQuestion | null {
  return ELIGIBILITY_INDEX.get(eligibilityLabelKey(label)) ?? null;
}

/** Compare answers to one canonical question without regard to case or spacing. */
export function eligibilityValueKey(
  kind: EligibilityAnswerKind,
  value: unknown,
): string {
  if (kind === 'yes_no') return yesNoValue(value) ?? '';
  return (typeof value === 'string' ? value : '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * The value to put on a form question from an answer saved under another
 * wording, or '' when the question may not accept it. Nothing is offered
 * unless the stored schema says what the question takes:
 * - a yes/no question takes only an answer that reads as yes or no;
 * - a choice takes only an answer that is one of its options;
 * - a text field takes a free-text answer as written, and a yes/no answer
 *   as Yes or No.
 */
export function eligibilityValueForQuestion(input: {
  ats: unknown;
  kind: EligibilityAnswerKind;
  question: Pick<AtsFormQuestion, 'control' | 'options' | 'type'>;
  value: string;
}): string {
  const editing = atsQuestionEditing(input.ats, input.question);
  if (!editing.known || editing.control === 'email') return '';
  const value =
    input.kind === 'yes_no' ? (yesNoValue(input.value) ?? '') : input.value;
  if (!value) return '';
  if (editing.control === 'yes_no') {
    return input.kind === 'yes_no' ? value : '';
  }
  if (editing.control === 'choice') {
    return matchingOption(input.question.options, value)?.label ?? '';
  }
  return answerFitsControl(input.ats, input.question, value) ? value : '';
}
