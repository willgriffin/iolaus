import { describe, expect, it } from 'vitest';
import {
  eligibilityLabelKey,
  eligibilityQuestionForLabel,
  eligibilityValueForQuestionType,
  eligibilityValueKey,
  yesNoAnswer,
} from './candidate-answer-eligibility';

describe('eligibilityQuestionForLabel', () => {
  it('groups wordings of the same question, whatever the punctuation or spelling', () => {
    const expected = { id: 'work_authorized:ca', kind: 'yes_no' };
    for (const label of [
      'Are you legally authorized to work in Canada?',
      'Are you legally authorised to work in Canada? *',
      'are you eligible to work in canada',
      'Do you have the legal right to work in Canada?',
    ]) {
      expect(eligibilityQuestionForLabel(label)).toEqual(expected);
    }
    for (const label of [
      'Are you authorized to work in the United States?',
      'Are you authorized to work in the U.S.?',
      'Are you authorized to work in the USA?',
    ]) {
      expect(eligibilityQuestionForLabel(label)?.id).toBe('work_authorized:us');
    }
  });

  it('keeps authorization and sponsorship apart', () => {
    const authorized = eligibilityQuestionForLabel(
      'Are you authorized to work in Canada?',
    );
    const sponsorship = eligibilityQuestionForLabel(
      'Will you now or in the future require sponsorship to work in Canada?',
    );
    expect(authorized?.id).toBe('work_authorized:ca');
    expect(sponsorship?.id).toBe('sponsorship_now_or_future:ca');
  });

  it('keeps countries, time frames and ages apart', () => {
    expect(
      eligibilityQuestionForLabel('Are you authorized to work in Germany?')?.id,
    ).toBe('work_authorized:de');
    expect(
      eligibilityQuestionForLabel(
        'Do you require sponsorship to work in Canada?',
      )?.id,
    ).toBe('sponsorship_now:ca');
    expect(eligibilityQuestionForLabel('Are you 18 or older?')?.id).toBe(
      'age_at_least_18',
    );
    expect(eligibilityQuestionForLabel('Are you over 18?')?.id).toBe(
      'age_over_18',
    );
    expect(eligibilityQuestionForLabel('Are you 21 or older?')).toBeNull();
  });

  it('leaves unknown wordings, and wordings with anything added, unmatched', () => {
    for (const label of [
      // No country named: the answer depends on where the job is.
      'Are you legally authorized to work?',
      'Will you now or in the future require sponsorship?',
      // The opposite polarity is not in any group.
      'Are you able to work in Canada without sponsorship?',
      // A known wording with more attached is a different question.
      'Are you authorized to work in Canada? If not, please explain.',
      // A country the table does not list.
      'Are you authorized to work in Atlantis?',
      'Work authorization',
      '',
    ]) {
      expect(eligibilityQuestionForLabel(label)).toBeNull();
    }
  });

  it('groups free-text country questions by what they ask', () => {
    expect(eligibilityQuestionForLabel('Country of residence')).toEqual({
      id: 'country_of_residence',
      kind: 'text',
    });
    expect(
      eligibilityQuestionForLabel('Which country do you currently reside in?')
        ?.id,
    ).toBe('country_of_residence');
    expect(eligibilityQuestionForLabel('Country of citizenship')?.id).toBe(
      'country_of_citizenship',
    );
    expect(
      eligibilityQuestionForLabel('Which country issued your passport?')?.id,
    ).toBe('passport_country');
  });
});

describe('eligibility values', () => {
  it('reads only a plain yes or no', () => {
    expect(yesNoAnswer('Yes')).toBe('Yes');
    expect(yesNoAnswer(' no. ')).toBe('No');
    expect(yesNoAnswer('Yes, as a citizen')).toBeNull();
    expect(yesNoAnswer('true')).toBeNull();
    expect(yesNoAnswer('')).toBeNull();
  });

  it('compares values by kind', () => {
    expect(eligibilityValueKey('yes_no', 'YES')).toBe('Yes');
    expect(eligibilityValueKey('yes_no', 'maybe')).toBe('');
    expect(eligibilityValueKey('text', '  New   Zealand ')).toBe('new zealand');
    expect(eligibilityLabelKey('U.S.A.?')).toBe('u s a');
  });

  it('gives a free-text question the saved value as written', () => {
    for (const [ats, type] of [
      ['greenhouse', 'input_text'],
      ['greenhouse', 'textarea'],
      ['ashby', 'String'],
      ['lever', 'text'],
    ]) {
      expect(
        eligibilityValueForQuestionType({
          ats,
          kind: 'yes_no',
          type,
          value: 'yes',
        }),
      ).toBe('yes');
    }
  });

  it('gives a yes/no question type only a yes or no', () => {
    expect(
      eligibilityValueForQuestionType({
        ats: 'ashby',
        kind: 'yes_no',
        type: 'Boolean',
        value: 'yes',
      }),
    ).toBe('Yes');
    expect(
      eligibilityValueForQuestionType({
        ats: 'ashby',
        kind: 'text',
        type: 'Boolean',
        value: 'Canada',
      }),
    ).toBe('');
  });

  it('gives nothing to a choice question or an unknown type or form', () => {
    for (const [ats, type] of [
      ['greenhouse', 'multi_value_single_select'],
      ['greenhouse', 'multi_value_multi_select'],
      ['ashby', 'ValueSelect'],
      ['lever', 'custom-question'],
      ['greenhouse', 'String'],
      ['unknown', 'input_text'],
      ['greenhouse', ''],
    ]) {
      expect(
        eligibilityValueForQuestionType({
          ats,
          kind: 'yes_no',
          type,
          value: 'Yes',
        }),
      ).toBe('');
    }
  });
});
