import { describe, expect, it } from 'vitest';
import {
  eligibilityLabelKey,
  eligibilityQuestionForLabel,
  eligibilityValueForQuestion,
  eligibilityValueKey,
} from './candidate-answer-eligibility';

describe('eligibilityQuestionForLabel', () => {
  it('groups wordings of the same question, whatever the punctuation or spelling', () => {
    const expected = { id: 'work_authorized:ca', kind: 'yes_no' };
    for (const label of [
      'Are you legally authorized to work in Canada?',
      'Are you legally authorised to work in Canada? *',
      'are you legally entitled to work in canada',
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
        'Do you currently require sponsorship to work in Canada?',
      )?.id,
    ).toBe('sponsorship_now:ca');
    // No time frame: some forms mean now, others now or later.
    expect(
      eligibilityQuestionForLabel(
        'Do you require sponsorship to work in Canada?',
      ),
    ).toBeNull();
    expect(
      eligibilityQuestionForLabel(
        'Do you require visa sponsorship to work in the United States?',
      ),
    ).toBeNull();
    expect(eligibilityQuestionForLabel('Are you 18 or older?')?.id).toBe(
      'age_at_least_18',
    );
    expect(eligibilityQuestionForLabel('Are you over 18?')?.id).toBe(
      'age_over_18',
    );
    expect(eligibilityQuestionForLabel('Are you 21 or older?')).toBeNull();
    // "Currently" and "eligible" are not the untimed "authorized" question.
    expect(
      eligibilityQuestionForLabel(
        'Are you currently authorized to work in Canada?',
      )?.id,
    ).toBe('work_authorized_currently:ca');
    expect(
      eligibilityQuestionForLabel('Are you eligible to work in Canada?')?.id,
    ).toBe('work_eligible:ca');
    // Words in another script may be a qualifier: the label matches nothing.
    expect(
      eligibilityQuestionForLabel(
        'Are you authorized to work in Canada?（スポンサーなしで）',
      ),
    ).toBeNull();
    expect(eligibilityLabelKey('Êtes-vous autorisé')).toBe('');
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
  const offer = (
    ats: string,
    question: Record<string, unknown>,
    value = 'yes',
    kind: 'text' | 'yes_no' = 'yes_no',
  ) =>
    eligibilityValueForQuestion({
      ats,
      kind,
      question: question as never,
      value,
    });
  const yesNo = [
    { label: 'Yes', value: '1' },
    { label: 'No', value: '0' },
  ];
  const countries = [
    { label: 'Fictional Atlantis', value: 'a' },
    { label: 'Fictional Lemuria', value: 'l' },
  ];

  it('compares values by kind', () => {
    expect(eligibilityValueKey('yes_no', 'YES')).toBe('Yes');
    expect(eligibilityValueKey('yes_no', 'maybe')).toBe('');
    expect(eligibilityValueKey('yes_no', 'Yes, as a citizen')).toBe('');
    expect(eligibilityValueKey('text', '  New   Zealand ')).toBe('new zealand');
    expect(eligibilityLabelKey('U.S.A.?')).toBe('u s a');
  });

  it('gives a yes/no question the canonical yes or no', () => {
    expect(offer('ashby', { type: 'Boolean' })).toBe('Yes');
    expect(offer('ashby', { type: 'Boolean' }, 'NO')).toBe('No');
    // A choice between exactly yes and no is a yes/no question.
    expect(
      offer('greenhouse', {
        options: yesNo,
        type: 'multi_value_single_select',
      }),
    ).toBe('Yes');
    expect(
      offer('lever', { control: 'choice', options: yesNo, type: 'text' }),
    ).toBe('Yes');
    // A free-text answer is never put on a yes/no question.
    expect(
      offer('ashby', { type: 'Boolean' }, 'Fictional Atlantis', 'text'),
    ).toBe('');
  });

  it('gives a choice only a value that is one of its options', () => {
    const question = { options: countries, type: 'multi_value_single_select' };
    expect(offer('greenhouse', question, 'fictional lemuria', 'text')).toBe(
      'Fictional Lemuria',
    );
    expect(offer('greenhouse', question, 'Fictional Mu', 'text')).toBe('');
    // Yes is not one of these options.
    expect(offer('greenhouse', question)).toBe('');
    expect(
      offer('greenhouse', {
        options: [...yesNo, { label: 'Fictional maybe', value: '2' }],
        type: 'multi_value_single_select',
      }),
    ).toBe('Yes');
  });

  it('gives a text field the saved value, and a yes/no answer as Yes or No', () => {
    expect(offer('greenhouse', { type: 'input_text' })).toBe('Yes');
    expect(offer('greenhouse', { type: 'textarea' }, 'no')).toBe('No');
    expect(
      offer('ashby', { type: 'String' }, 'Fictional Atlantis', 'text'),
    ).toBe('Fictional Atlantis');
    expect(offer('lever', { control: 'text', type: 'text' })).toBe('Yes');
  });

  it('gives nothing when the schema does not say what the question takes', () => {
    for (const [ats, question] of [
      // Lever's type is a page class: without a recorded control it could be
      // a radio group or a select.
      ['lever', { type: 'text' }],
      ['lever', { type: 'custom-question' }],
      // A choice whose options were not recorded.
      ['greenhouse', { type: 'multi_value_single_select' }],
      ['ashby', { type: 'ValueSelect' }],
      ['greenhouse', { type: 'multi_value_multi_select' }],
      ['greenhouse', { type: 'String' }],
      ['unknown', { type: 'input_text' }],
      ['greenhouse', { type: '' }],
      ['ashby', { type: 'Email' }],
    ] as const) {
      expect(offer(ats, question)).toBe('');
    }
  });
});
