import { describe, expect, it } from 'vitest';
import { atsLiveSubmissionAvailable, parseAtsFormSchema } from './index.js';
import {
  atsQuestionEditing,
  canonicalAnswerValue,
  isShortAnswerControl,
  yesNoValue,
} from './question-control.js';

const yesNoOptions = [
  { label: 'Yes', value: '1' },
  { label: 'No', value: '0' },
];
const shapes = [
  { label: 'Fictional circle', value: 'c' },
  { label: 'Fictional square', value: 's' },
];

describe('atsQuestionEditing', () => {
  it('follows each form’s own question type', () => {
    const control = (ats: string, type: string) =>
      atsQuestionEditing(ats, { type }).control;
    expect(control('ashby', 'Boolean')).toBe('yes_no');
    expect(control('ashby', 'Email')).toBe('email');
    expect(control('ashby', 'String')).toBe('text');
    expect(control('ashby', 'LongText')).toBe('long_text');
    expect(control('greenhouse', 'input_text')).toBe('text');
    expect(control('greenhouse', 'textarea')).toBe('long_text');
  });

  it('edits anything it does not recognise as multi-line text', () => {
    expect(atsQuestionEditing('ashby', { type: 'Date' }).control).toBe(
      'long_text',
    );
    // Lever's type is a page class, not an input kind.
    expect(atsQuestionEditing('lever', { type: 'text' }).control).toBe(
      'long_text',
    );
    expect(atsQuestionEditing('unknown', { type: 'input_text' }).control).toBe(
      'long_text',
    );
  });

  it('uses the control the adapter recorded before the type', () => {
    expect(
      atsQuestionEditing('lever', { control: 'email', type: 'text' }).control,
    ).toBe('email');
  });

  it('offers a choice only when its options were recorded', () => {
    expect(
      atsQuestionEditing('greenhouse', {
        options: shapes,
        type: 'multi_value_single_select',
      }),
    ).toEqual({
      control: 'choice',
      known: true,
      options: ['Fictional circle', 'Fictional square'],
    });
    expect(
      atsQuestionEditing('greenhouse', { type: 'multi_value_single_select' }),
    ).toEqual({ control: 'long_text', known: false, options: [] });
    expect(atsQuestionEditing('ashby', { type: 'ValueSelect' }).control).toBe(
      'long_text',
    );
  });

  it('treats a choice between exactly yes and no as a yes/no question', () => {
    expect(
      atsQuestionEditing('greenhouse', {
        options: yesNoOptions,
        type: 'multi_value_single_select',
      }).control,
    ).toBe('yes_no');
    expect(
      atsQuestionEditing('greenhouse', {
        options: [...yesNoOptions, { label: 'Fictional maybe', value: '2' }],
        type: 'multi_value_single_select',
      }).control,
    ).toBe('choice');
  });
});

describe('canonicalAnswerValue', () => {
  it('stores one value for yes and one for no', () => {
    const question = { type: 'Boolean' };
    for (const typed of ['yes', ' YES ', 'y', 'true', 'Yes']) {
      expect(canonicalAnswerValue('ashby', question, typed)).toBe('Yes');
    }
    for (const typed of ['no', 'N', 'False']) {
      expect(canonicalAnswerValue('ashby', question, typed)).toBe('No');
    }
  });

  it('keeps an answer it cannot read as yes or no exactly as typed', () => {
    expect(
      canonicalAnswerValue('ashby', { type: 'Boolean' }, 'Fictional maybe'),
    ).toBe('Fictional maybe');
    expect(yesNoValue('yes, with a condition')).toBeNull();
  });

  it('stores the form’s own label for a choice', () => {
    const question = { options: shapes, type: 'multi_value_single_select' };
    expect(
      canonicalAnswerValue('greenhouse', question, 'fictional SQUARE'),
    ).toBe('Fictional square');
    expect(
      canonicalAnswerValue('greenhouse', question, 'Fictional triangle'),
    ).toBe('Fictional triangle');
  });

  it('leaves free text alone, even when it reads as yes or no', () => {
    expect(
      canonicalAnswerValue('greenhouse', { type: 'input_text' }, 'yes'),
    ).toBe('yes');
  });
});

describe('isShortAnswerControl', () => {
  it('counts short text, email and yes/no, and nothing else', () => {
    expect(
      (['text', 'email', 'yes_no', 'long_text', 'choice'] as const).map(
        isShortAnswerControl,
      ),
    ).toEqual([true, true, true, false, false]);
  });
});

describe('parseAtsFormSchema with options', () => {
  const schema = (question: Record<string, unknown>) =>
    JSON.stringify({
      ats: 'greenhouse',
      boardToken: 'fictional',
      fetchedAt: '2026-10-01T00:00:00.000Z',
      jobId: '1',
      questions: [
        { id: 'q', label: 'Fictional', required: true, type: 't', ...question },
      ],
    });

  it('accepts a schema stored before options were recorded', () => {
    expect(
      parseAtsFormSchema(schema({}))?.questions[0].options,
    ).toBeUndefined();
  });

  it('accepts well-formed options and a known control', () => {
    expect(
      parseAtsFormSchema(schema({ control: 'choice', options: shapes }))
        ?.questions[0].options,
    ).toEqual(shapes);
  });

  it('rejects malformed options or an unknown control', () => {
    expect(parseAtsFormSchema(schema({ options: 'nope' }))).toBeNull();
    expect(
      parseAtsFormSchema(schema({ options: [{ label: 'x' }] })),
    ).toBeNull();
    expect(parseAtsFormSchema(schema({ control: 'slider' }))).toBeNull();
  });
});

describe('atsLiveSubmissionAvailable', () => {
  it('is false for every form, even with live submission switched on', () => {
    for (const ats of ['greenhouse', 'ashby', 'lever', 'unknown', '']) {
      expect(
        atsLiveSubmissionAvailable(ats, { dryRun: false, enabled: true }),
      ).toBe(false);
    }
  });
});
