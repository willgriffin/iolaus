// How a stored form question is answered in the editor (#447).
//
// The control follows what the stored schema says: the adapter's recorded
// `control` first (Lever), then the ATS's own question type. Anything not
// recognised is edited as multi-line text, so no answer is ever flattened or
// forced into a choice the form may not have.
import type {
  AtsFormOption,
  AtsFormQuestion,
  AtsQuestionControl,
} from './types.js';

const CONTROL_BY_TYPE: Record<string, Record<string, AtsQuestionControl>> = {
  ashby: {
    Boolean: 'yes_no',
    Email: 'email',
    LongText: 'long_text',
    String: 'text',
    ValueSelect: 'choice',
  },
  greenhouse: {
    input_text: 'text',
    multi_value_single_select: 'choice',
    textarea: 'long_text',
  },
  lever: {},
};

export const YES = 'Yes';
export const NO = 'No';

/** Read an answer as the canonical Yes or No; anything else is null. */
export function yesNoValue(value: unknown): typeof NO | typeof YES | null {
  const key = (typeof value === 'string' ? value : '').trim().toLowerCase();
  if (key === 'yes' || key === 'y' || key === 'true') return YES;
  if (key === 'no' || key === 'n' || key === 'false') return NO;
  return null;
}

/** The option whose label an answer names, compared without regard to case. */
export function matchingOption(
  options: readonly AtsFormOption[] | undefined,
  value: unknown,
): AtsFormOption | null {
  const key = (typeof value === 'string' ? value : '').trim().toLowerCase();
  if (!key) return null;
  return (
    (options ?? []).find(
      (option) => option.label.trim().toLowerCase() === key,
    ) ?? null
  );
}

/** A yes/no question's options, when its choices are exactly yes and no. */
function isYesNoChoice(options: readonly AtsFormOption[] | undefined): boolean {
  return (
    options?.length === 2 &&
    new Set(options.map((option) => yesNoValue(option.label))).size === 2 &&
    options.every((option) => yesNoValue(option.label) !== null)
  );
}

export interface AtsQuestionEditing {
  control: AtsQuestionControl;
  /** Option labels of a choice, in the form's order; empty otherwise. */
  options: string[];
  /**
   * True when the schema says what the question takes. False when the
   * control is only the fallback for a type that is not recognised, or for
   * a choice whose options were not recorded.
   */
  known: boolean;
}

/**
 * The control for a question as the schema describes it. A choice needs its
 * options: without them it is edited as text.
 */
export function atsQuestionEditing(
  ats: unknown,
  question: Pick<AtsFormQuestion, 'control' | 'options' | 'type'>,
): AtsQuestionEditing {
  const byType =
    CONTROL_BY_TYPE[typeof ats === 'string' ? ats.trim() : '']?.[
      typeof question.type === 'string' ? question.type.trim() : ''
    ];
  const control = question.control ?? byType;
  if (!control) return { control: 'long_text', known: false, options: [] };
  if (control !== 'choice') return { control, known: true, options: [] };
  // A choice between exactly yes and no is a yes/no question.
  if (isYesNoChoice(question.options)) {
    return { control: 'yes_no', known: true, options: [] };
  }
  const options = (question.options ?? []).map((option) => option.label);
  return options.length > 0
    ? { control: 'choice', known: true, options }
    : { control: 'long_text', known: false, options: [] };
}

/**
 * The value to store for a submitted answer: the canonical Yes or No on a
 * yes/no question, the form's own option label on a choice, and the text as
 * typed otherwise. A value the control cannot read is kept as typed, never
 * dropped or guessed.
 */
export function canonicalAnswerValue(
  ats: unknown,
  question: Pick<AtsFormQuestion, 'control' | 'options' | 'type'>,
  value: string,
): string {
  const editing = atsQuestionEditing(ats, question);
  if (editing.control === 'yes_no') return yesNoValue(value) ?? value;
  if (editing.control === 'choice') {
    return matchingOption(question.options, value)?.label ?? value;
  }
  return value;
}

/** Short answers: the ones remembered for future applications by default. */
export function isShortAnswerControl(control: AtsQuestionControl): boolean {
  return control === 'text' || control === 'email' || control === 'yes_no';
}

/**
 * True when the control can show this answer: yes or no on a yes/no
 * question, one of the options on a choice, one line in a one-line field.
 * An answer that does not fit keeps its question on multi-line text.
 */
export function answerFitsControl(
  ats: unknown,
  question: Pick<AtsFormQuestion, 'control' | 'options' | 'type'>,
  value: string,
): boolean {
  if (!value) return true;
  const { control } = atsQuestionEditing(ats, question);
  if (control === 'yes_no') return yesNoValue(value) !== null;
  if (control === 'choice') {
    return matchingOption(question.options, value) !== null;
  }
  return control === 'long_text' || !value.includes('\n');
}
