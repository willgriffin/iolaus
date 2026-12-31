import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AtsFormSchema } from './ats/types';
import {
  candidateProfileFacts,
  describeApplicationAnswersBody,
  eligibilityAnswersFromLibrary,
  loadApplicationAnswersEditorState,
  normalizeAnswerLabel,
  profileFactForLabel,
  profileFactsWithLinks,
  reusableAnswersFromLibrary,
  seedApplicationAnswers,
  seedApplicationAnswersFromCandidateProfile,
} from './candidate-answers';

// In-memory stand-in for the SMRT collection layer used by the DB-touching
// seeding/loader functions.
const mocks = vi.hoisted(() => ({
  collections: new Map<string, { records: Record<string, unknown>[] }>(),
}));

vi.mock('./smrt.js', () => ({
  getCollection: vi.fn(async (className: string) => {
    const found = mocks.collections.get(className);
    if (!found) throw new Error(`Missing collection ${className}`);
    return {
      list: async (options: Record<string, unknown> = {}) => {
        let rows: Record<string, unknown>[] = found.records.map((record) => ({
          candidateProfileId: 'profile-1',
          ...(className === 'CandidateProfile' ? { id: 'profile-1' } : {}),
          ownerUserId: 'user-1',
          tenantId: 'tenant-1',
          ...record,
        }));
        const where = options.where as Record<string, unknown> | undefined;
        if (where) {
          rows = rows.filter((row) =>
            Object.entries(where).every(([key, value]) => row[key] === value),
          );
        }
        const orderBy = String(options.orderBy ?? '');
        if (orderBy.endsWith('updated_at DESC')) {
          rows.sort((a, b) =>
            String(b.updated_at ?? '').localeCompare(
              String(a.updated_at ?? ''),
            ),
          );
        }
        const limit =
          typeof options.limit === 'number' ? options.limit : rows.length;
        return rows.slice(0, limit);
      },
    };
  }),
}));

// The Greenhouse form used across these tests mirrors the real walkthrough:
// stable identity/contact questions plus role-specific judgment questions.
function greenhouseSchema(
  questions: AtsFormSchema['questions'],
): AtsFormSchema {
  return {
    ats: 'greenhouse',
    boardToken: 'acme',
    fetchedAt: '2026-08-28T00:00:00.000Z',
    jobId: '123',
    questions,
  };
}

const fullFacts = {
  email: 'will@example.com',
  firstName: 'Example',
  fullName: 'Example Candidate',
  githubUrl: 'https://github.com/iolaus',
  lastName: 'Candidate',
  linkedinUrl: 'https://www.linkedin.com/in/iolaus',
  location: 'Boulder, CO',
  phone: '+1 303 555 0123',
  workAuthorization: 'US citizen; no sponsorship needed',
};

const candidateSubject = {
  profileId: 'profile-1',
  tenantId: 'tenant-1',
  userId: 'user-1',
};

function schemaJson(schema: AtsFormSchema): string {
  return JSON.stringify(schema);
}

describe('normalizeAnswerLabel', () => {
  it('lowercases, preserves punctuation, and collapses whitespace', () => {
    expect(normalizeAnswerLabel('  First  Name *')).toBe('first name %2a');
    expect(normalizeAnswerLabel('Phone:')).toBe('phone%3a');
    expect(normalizeAnswerLabel('Why this role?')).toBe('why this role%3f');
    expect(normalizeAnswerLabel('')).toBe('');
  });

  it('percent-encodes interior punctuation so keys stay injective', () => {
    expect(normalizeAnswerLabel('E-Mail Address')).toBe('e%2dmail address');
    expect(normalizeAnswerLabel('Phone-Number (Mobile')).toBe(
      'phone%2dnumber %28mobile',
    );
  });

  it('never collides labels that differ only in symbols', () => {
    const terminalVariants = ['C++', 'C#', 'C@', 'C--'];
    const terminalKeys = new Set(
      terminalVariants.map((label) => normalizeAnswerLabel(label)),
    );
    expect(terminalKeys.size).toBe(terminalVariants.length);

    const variants = ['C++', 'C#', 'C@', 'C--'].map(
      (symbol) => `Do you have ${symbol} experience?`,
    );
    const keys = new Set(variants.map((label) => normalizeAnswerLabel(label)));
    expect(keys.size).toBe(variants.length);
    expect(normalizeAnswerLabel('Do you have C++ experience?')).toBe(
      'do you have c%2b%2b experience%3f',
    );
    expect(normalizeAnswerLabel('Do you have C# experience?')).toBe(
      'do you have c%23 experience%3f',
    );
  });
});

describe('profileFactForLabel', () => {
  it('maps stable identity/contact labels to profile facts', () => {
    expect(profileFactForLabel('First Name')).toBe('firstName');
    expect(profileFactForLabel('Last name')).toBe('lastName');
    expect(profileFactForLabel('Full Name')).toBe('fullName');
    expect(profileFactForLabel('E-Mail Address')).toBe('email');
    expect(profileFactForLabel('Phone')).toBe('phone');
    expect(profileFactForLabel('Phone Number')).toBe('phone');
    expect(profileFactForLabel('Mobile')).toBe('phone');
    expect(profileFactForLabel('LinkedIn Profile URL')).toBe('linkedinUrl');
    expect(profileFactForLabel('GitHub')).toBe('githubUrl');
    expect(profileFactForLabel('Current Location')).toBe('location');
    expect(profileFactForLabel('Work Authorization')).toBe('workAuthorization');
  });

  it('refuses fuzzy or partial matches so judgment questions never map', () => {
    expect(profileFactForLabel('What is your phone number?')).toBeNull();
    expect(
      profileFactForLabel('Are you legally authorized to work in the US?'),
    ).toBeNull();
    expect(profileFactForLabel('First and last name')).toBeNull();
    expect(profileFactForLabel('Why this role?')).toBeNull();
    expect(profileFactForLabel('')).toBeNull();
  });
});

describe('candidateProfileFacts', () => {
  it('prefers the display name but can compose one from legal name parts', () => {
    expect(
      candidateProfileFacts({ name: 'Example Candidate', firstName: 'Example' })
        .fullName,
    ).toBe('Example Candidate');
    expect(
      candidateProfileFacts({ firstName: 'Example', lastName: 'Candidate' })
        .fullName,
    ).toBe('Example Candidate');
  });

  it('keeps missing values empty instead of inventing them', () => {
    const facts = candidateProfileFacts({ name: 'Example Candidate' });
    expect(facts.phone).toBe('');
    expect(facts.email).toBe('');
    expect(facts.githubUrl).toBe('');
  });
});

describe('seedApplicationAnswers', () => {
  const identityQuestions: AtsFormSchema['questions'] = [
    {
      id: 'first_name',
      label: 'First Name',
      required: true,
      type: 'input_text',
    },
    { id: 'last_name', label: 'Last Name', required: true, type: 'input_text' },
    { id: 'email', label: 'Email', required: true, type: 'input_text' },
    { id: 'phone', label: 'Phone', required: true, type: 'input_text' },
    {
      id: 'linkedin',
      label: 'LinkedIn Profile',
      required: false,
      type: 'input_text',
    },
    { id: 'github', label: 'GitHub URL', required: false, type: 'input_text' },
  ];

  it('pre-populates identity and contact fields from profile facts', () => {
    const { answers, seededFrom } = seedApplicationAnswers({
      existingAnswers: {},
      facts: fullFacts,
      reusableAnswers: {},
      schema: greenhouseSchema(identityQuestions),
    });

    expect(answers).toEqual({
      email: 'will@example.com',
      first_name: 'Example',
      github: 'https://github.com/iolaus',
      last_name: 'Candidate',
      linkedin: 'https://www.linkedin.com/in/iolaus',
      phone: '+1 303 555 0123',
    });
    expect(
      Object.values(seededFrom).every((source) => source === 'profile'),
    ).toBe(true);
  });

  it('never invents values: unmapped or unknown questions stay unanswered', () => {
    const { answers } = seedApplicationAnswers({
      existingAnswers: {},
      facts: fullFacts,
      reusableAnswers: {},
      schema: greenhouseSchema([
        ...identityQuestions,
        {
          id: 'q_cover',
          label: 'Why this role?',
          required: true,
          type: 'textarea',
        },
        {
          id: 'q_auth',
          label: 'Are you legally authorized to work in the United States?',
          required: true,
          type: 'input_text',
        },
        {
          id: 'q_empty',
          label: 'Fax Number',
          required: false,
          type: 'input_text',
        },
      ]),
    });

    expect(answers.q_cover).toBeUndefined();
    expect(answers.q_auth).toBeUndefined();
    expect(answers.q_empty).toBeUndefined();
  });

  it('never overwrites the application’s own existing answers', () => {
    const { answers, seededFrom } = seedApplicationAnswers({
      existingAnswers: { phone: '+1 555 000 9999' },
      facts: fullFacts,
      reusableAnswers: {},
      schema: greenhouseSchema(identityQuestions),
    });

    expect(answers.phone).toBe('+1 555 000 9999');
    expect(seededFrom.phone).toBeUndefined();
    expect(answers.email).toBe('will@example.com');
  });

  it('prefers an explicitly saved reusable answer over the profile alias', () => {
    const { answers, seededFrom } = seedApplicationAnswers({
      existingAnswers: {},
      facts: fullFacts,
      reusableAnswers: { 'first name': 'Alex' },
      schema: greenhouseSchema(identityQuestions),
    });

    expect(answers.first_name).toBe('Alex');
    expect(seededFrom.first_name).toBe('library');
  });

  it('seeds role-specific answers only from explicitly reusable library entries', () => {
    const { answers, seededFrom } = seedApplicationAnswers({
      existingAnswers: {},
      facts: fullFacts,
      // Keys are normalized labels, as stored by the reuse upsert.
      reusableAnswers: {
        'why this role%3f': 'Developer-experience work is my specialty.',
      },
      schema: greenhouseSchema([
        ...identityQuestions,
        {
          id: 'q_cover',
          label: 'Why this role?',
          required: true,
          type: 'textarea',
        },
      ]),
    });

    expect(answers.q_cover).toBe('Developer-experience work is my specialty.');
    expect(seededFrom.q_cover).toBe('library');
  });

  it('skips file questions (the resume artifact is not a typed answer)', () => {
    const { answers } = seedApplicationAnswers({
      existingAnswers: {},
      facts: fullFacts,
      reusableAnswers: {},
      schema: greenhouseSchema([
        { id: 'resume', label: 'Resume', required: true, type: 'input_file' },
        { id: 'email', label: 'Email', required: true, type: 'input_text' },
      ]),
    });

    expect(answers.resume).toBeUndefined();
    expect(answers.email).toBe('will@example.com');
  });
});

describe('reusableAnswersFromLibrary', () => {
  it('indexes active rows by normalized label and skips unusable rows', () => {
    expect(
      reusableAnswersFromLibrary([
        {
          label: 'Why this role?',
          labelKey: 'why this role%3f',
          value: 'Fit.',
        },
        { label: 'Notice period', value: ' 4 weeks ' },
        { label: '', labelKey: '', value: 'orphan' },
        {
          active: false,
          label: 'Old answer',
          labelKey: 'old answer',
          value: 'x',
        },
        { label: 'Blank', labelKey: 'blank', value: '   ' },
      ]),
    ).toEqual({
      'notice period': '4 weeks',
      'why this role%3f': 'Fit.',
    });
  });

  it('uses the stored label to safely canonicalize legacy key encodings', () => {
    expect(
      reusableAnswersFromLibrary([
        {
          label: 'C++',
          labelKey: 'c',
          value: 'Five years of production C++ experience.',
        },
      ]),
    ).toEqual({
      'c%2b%2b': 'Five years of production C++ experience.',
    });
  });

  it('resolves duplicate label keys to the newest row, including Date timestamps', () => {
    const older = new Date('2026-08-01T00:00:00.000Z');
    const newer = new Date('2026-08-27T00:00:00.000Z');
    expect(
      reusableAnswersFromLibrary([
        {
          id: 'old',
          label: 'Why this role?',
          labelKey: 'why this role%3f',
          updated_at: older,
          value: 'Stale copy.',
        },
        {
          id: 'new',
          label: 'Why this role?',
          labelKey: 'why this role%3f',
          updated_at: newer,
          value: 'Fresh copy.',
        },
      ]),
    ).toEqual({ 'why this role%3f': 'Fresh copy.' });

    // Identical timestamps still resolve deterministically (id DESC
    // tie-break) instead of depending on database iteration order.
    expect(
      reusableAnswersFromLibrary([
        { id: 'a', label: 'Q', labelKey: 'q', updated_at: older, value: 'A' },
        { id: 'b', label: 'Q', labelKey: 'q', updated_at: older, value: 'B' },
      ]),
    ).toEqual({ q: 'B' });
  });
});

describe('describeApplicationAnswersBody', () => {
  it('renders readable per-question lines instead of a JSON blob', () => {
    const body = describeApplicationAnswersBody({
      applicationInstructions: 'Use the Greenhouse form.',
      requiredAnswersJson: JSON.stringify({
        first_name: 'Example',
      }),
      requiredQuestionsJson: schemaJson(
        greenhouseSchema([
          {
            id: 'first_name',
            label: 'First Name',
            required: true,
            type: 'input_text',
          },
          {
            id: 'q_cover',
            label: 'Why this role?',
            required: true,
            type: 'textarea',
          },
        ]),
      ),
      requiredAnswers: 'Compensation expectations: flexible.',
    });

    expect(body).toContain('Instructions: Use the Greenhouse form.');
    expect(body).toContain(
      'Required answers: Compensation expectations: flexible.',
    );
    expect(body).toContain('## Application form (greenhouse)');
    expect(body).toContain('- First Name: Example');
    expect(body).toContain('- Why this role?: (unanswered)');
    expect(body).not.toContain('"questions"');
    expect(body).not.toContain('"first_name"');
  });

  it('changes when the stored answers change so review fingerprints move', () => {
    const schema = greenhouseSchema([
      { id: 'q1', label: 'Email', required: true, type: 'input_text' },
    ]);
    const before = describeApplicationAnswersBody({
      requiredAnswersJson: '{}',
      requiredQuestionsJson: schemaJson(schema),
    });
    const after = describeApplicationAnswersBody({
      requiredAnswersJson: JSON.stringify({ q1: 'will@example.com' }),
      requiredQuestionsJson: schemaJson(schema),
    });

    expect(before).toContain('- Email: (unanswered)');
    expect(after).toContain('- Email: will@example.com');
    expect(before).not.toBe(after);
  });

  it('carries a canonical digest so the fingerprint covers the full stored schema and answers', () => {
    const base = {
      ats: 'greenhouse',
      boardToken: 'acme',
      fetchedAt: '2026-08-28T00:00:00.000Z',
      jobId: '123',
      questions: [
        { id: 'q1', label: 'Email', required: true, type: 'input_text' },
      ],
    };
    // Same readable rendering, materially different wire representation:
    // only a required flag differs, and the displayed body would be
    // identical without the digest.
    const schemaA = schemaJson(greenhouseSchema(base.questions));
    const schemaB = schemaJson(
      greenhouseSchema([{ ...base.questions[0], required: false }]),
    );
    const bodyA = describeApplicationAnswersBody({
      requiredAnswersJson: '{}',
      requiredQuestionsJson: schemaA,
    });
    const bodyB = describeApplicationAnswersBody({
      requiredAnswersJson: '{}',
      requiredQuestionsJson: schemaB,
    });

    expect(bodyA).toMatch(/Answers fingerprint digest: [0-9a-f]{64}$/);
    expect(bodyB).toMatch(/Answers fingerprint digest: [0-9a-f]{64}$/);
    expect(bodyA).not.toBe(bodyB);
  });
});

describe('seedApplicationAnswersFromCandidateProfile', () => {
  beforeEach(() => {
    mocks.collections.clear();
    mocks.collections.set('CandidateProfileLink', { records: [] });
  });

  it('fills only missing answers on the given application and leaves other applications untouched', async () => {
    mocks.collections.set('CandidateProfile', {
      records: [
        {
          active: true,
          email: 'will@example.com',
          firstName: 'Example',
          lastName: 'Candidate',
          name: 'Example Candidate',
          phone: '+1 303 555 0123',
          profileKey: 'default',
        },
      ],
    });
    mocks.collections.set('CandidateAnswer', { records: [] });

    const schema = greenhouseSchema([
      {
        id: 'first_name',
        label: 'First Name',
        required: true,
        type: 'input_text',
      },
      {
        id: 'phone',
        label: 'Phone Number',
        required: true,
        type: 'input_text',
      },
      {
        id: 'q_cover',
        label: 'Why this role?',
        required: true,
        type: 'textarea',
      },
    ]);
    const application: Record<string, unknown> = {
      id: 'app-1',
      requiredAnswersJson: JSON.stringify({
        phone: '+1 555 000 9999',
      }),
      requiredQuestionsJson: schemaJson(schema),
    };
    const untouchedApplication: Record<string, unknown> = {
      id: 'app-2',
      requiredAnswersJson: '{}',
      requiredQuestionsJson: schemaJson(schema),
    };

    const result = await seedApplicationAnswersFromCandidateProfile(
      application,
      candidateSubject,
    );

    expect(result.seeded).toBe(1);
    const answers = JSON.parse(String(application.requiredAnswersJson));
    expect(answers.first_name).toBe('Example');
    expect(answers.phone).toBe('+1 555 000 9999');
    expect(answers.q_cover).toBeUndefined();
    expect(
      JSON.parse(String(untouchedApplication.requiredAnswersJson)),
    ).toEqual({});
  });

  it('seeds explicitly reusable library answers by exact normalized label', async () => {
    mocks.collections.set('CandidateProfile', {
      records: [
        {
          active: true,
          name: 'Example Candidate',
          profileKey: 'default',
        },
      ],
    });
    mocks.collections.set('CandidateAnswer', {
      records: [
        {
          active: true,
          label: 'Why this role?',
          labelKey: 'why this role',
          profileKey: 'default',
          value: 'Developer-experience work is my specialty.',
        },
      ],
    });

    const application: Record<string, unknown> = {
      id: 'app-1',
      requiredAnswersJson: '{}',
      requiredQuestionsJson: schemaJson(
        greenhouseSchema([
          {
            id: 'q_cover',
            label: 'Why this role?',
            required: true,
            type: 'textarea',
          },
        ]),
      ),
    };

    const result = await seedApplicationAnswersFromCandidateProfile(
      application,
      candidateSubject,
    );

    expect(result.seeded).toBe(1);
    expect(result.seededFrom.q_cover).toBe('library');
    expect(JSON.parse(String(application.requiredAnswersJson)).q_cover).toBe(
      'Developer-experience work is my specialty.',
    );
  });

  it('does nothing without a persisted schema', async () => {
    const application: Record<string, unknown> = {
      requiredAnswersJson: '{}',
      requiredQuestionsJson: '',
    };
    const result = await seedApplicationAnswersFromCandidateProfile(
      application,
      candidateSubject,
    );
    expect(result.seeded).toBe(0);
    expect(application.requiredAnswersJson).toBe('{}');
  });

  it('leaves the stored JSON byte-identical when nothing can be seeded', async () => {
    mocks.collections.set('CandidateProfile', {
      records: [{ active: true, profileKey: 'default' }],
    });
    mocks.collections.set('CandidateAnswer', { records: [] });

    const stored = '{ "q_cover": "kept" }';
    const application: Record<string, unknown> = {
      requiredAnswersJson: stored,
      requiredQuestionsJson: schemaJson(
        greenhouseSchema([
          {
            id: 'q_cover',
            label: 'Why this role?',
            required: true,
            type: 'textarea',
          },
        ]),
      ),
    };

    const result = await seedApplicationAnswersFromCandidateProfile(
      application,
      candidateSubject,
    );

    expect(result.seeded).toBe(0);
    expect(application.requiredAnswersJson).toBe(stored);
  });
});

describe('loadApplicationAnswersEditorState', () => {
  beforeEach(() => {
    mocks.collections.clear();
    mocks.collections.set('CandidateProfileLink', { records: [] });
  });

  it('gives each question its control, and keeps unreadable stored answers visible', async () => {
    mocks.collections.set('CandidateProfile', {
      records: [
        {
          active: true,
          email: 'fictional@example.invalid',
          profileKey: 'default',
        },
      ],
    });
    mocks.collections.set('CandidateAnswer', { records: [] });
    const question = (id: string, type: string, extra = {}) => ({
      id,
      label: `Fictional ${id}`,
      required: true,
      type,
      ...extra,
    });
    const options = [
      { label: 'Fictional one', value: '1' },
      { label: 'Fictional two', value: '2' },
    ];

    const state = await loadApplicationAnswersEditorState(
      {
        requiredAnswersJson: JSON.stringify({
          choice_off: 'Fictional three',
          choice_ok: 'fictional two',
          lines: 'Fictional first line\nFictional second line',
          yn_free: 'Fictional prose answer',
          yn_typed: 'yes',
        }),
        requiredQuestionsJson: JSON.stringify({
          ats: 'ashby',
          boardToken: 'fictional',
          fetchedAt: '2026-10-01T00:00:00.000Z',
          jobId: '1',
          questions: [
            question('yn_typed', 'Boolean'),
            question('yn_free', 'Boolean'),
            question('yn_unset', 'Boolean'),
            question('choice_ok', 'ValueSelect', { options }),
            question('choice_off', 'ValueSelect', { options }),
            question('lines', 'String'),
            { ...question('mail', 'Email'), label: 'Email' },
            question('long', 'LongText'),
          ],
        }),
      },
      candidateSubject,
    );

    const byId = Object.fromEntries(
      state.questions.map((entry) => [entry.id, entry]),
    );
    // Free-text yes is shown as the canonical value; stored JSON is untouched.
    expect(byId.yn_typed).toMatchObject({
      control: 'yes_no',
      rememberedByDefault: true,
      storedValue: 'yes',
      value: 'Yes',
    });
    // Prose on a yes/no question stays visible as text, never as unset.
    expect(byId.yn_free).toMatchObject({
      control: 'long_text',
      value: 'Fictional prose answer',
    });
    expect(byId.yn_unset).toMatchObject({
      answered: false,
      control: 'yes_no',
      value: '',
    });
    expect(byId.choice_ok).toMatchObject({
      control: 'choice',
      options: ['Fictional one', 'Fictional two'],
      rememberedByDefault: false,
      value: 'Fictional two',
    });
    expect(byId.choice_off).toMatchObject({
      control: 'long_text',
      options: [],
      value: 'Fictional three',
    });
    expect(byId.lines.control).toBe('long_text');
    // A profile suggestion is shown but is not an answer until it is saved,
    // and a question the profile answers is never remembered by default.
    expect(byId.mail).toMatchObject({
      answered: false,
      control: 'email',
      rememberedByDefault: false,
      source: 'profile',
      suggested: true,
      value: 'fictional@example.invalid',
    });
    expect(byId.long).toMatchObject({
      control: 'long_text',
      rememberedByDefault: false,
      suggested: false,
    });
  });

  it('labels each field with its source: profile-prefilled, application, or missing', async () => {
    mocks.collections.set('CandidateProfile', {
      records: [
        {
          active: true,
          email: 'will@example.com',
          firstName: 'Example',
          name: 'Example Candidate',
          phone: '+1 303 555 0123',
          profileKey: 'default',
        },
      ],
    });
    mocks.collections.set('CandidateAnswer', {
      records: [
        {
          active: true,
          label: 'Why this role?',
          labelKey: 'why this role',
          profileKey: 'default',
          value: 'Saved reusable answer.',
        },
      ],
    });

    const state = await loadApplicationAnswersEditorState(
      {
        requiredAnswersJson: JSON.stringify({
          first_name: 'Alex',
        }),
        requiredQuestionsJson: schemaJson(
          greenhouseSchema([
            {
              id: 'first_name',
              label: 'First Name',
              required: true,
              type: 'input_text',
            },
            { id: 'phone', label: 'Phone', required: true, type: 'input_text' },
            {
              id: 'q_cover',
              label: 'Why this role?',
              required: true,
              type: 'textarea',
            },
            {
              id: 'resume',
              label: 'Resume',
              required: true,
              type: 'input_file',
            },
          ]),
        ),
      },
      candidateSubject,
    );

    expect(state.hasSchema).toBe(true);
    expect(state.ats).toBe('greenhouse');
    expect(state.reusableAnswerCount).toBe(1);
    // The file question is excluded; every scalar question is present.
    expect(state.questions.map((question) => question.id)).toEqual([
      'first_name',
      'phone',
      'q_cover',
    ]);
    const byId = new Map(state.questions.map((q) => [q.id, q]));
    // Stored value differs from what the profile would seed now: the stored
    // copy is application-specific history, so it is labeled as such.
    expect(byId.get('first_name')).toMatchObject({
      answered: true,
      source: 'application',
      value: 'Alex',
    });
    // Not yet stored on this application, but the profile knows it: shown as
    // a profile-prefilled suggestion awaiting the user's save.
    expect(byId.get('phone')).toMatchObject({
      answered: false,
      source: 'profile',
      value: '+1 303 555 0123',
      savedForReuse: false,
    });
    expect(byId.get('q_cover')).toMatchObject({
      answered: false,
      source: 'library',
      // The library entry's value cannot match an unstored answer, so the
      // "saved" flag is false even though the label is in the library.
      inLibrary: true,
      savedForReuse: false,
      required: true,
      value: 'Saved reusable answer.',
    });
  });

  it('marks savedForReuse only when the library copy matches the stored value', async () => {
    mocks.collections.set('CandidateProfile', {
      records: [
        { active: true, name: 'Example Candidate', profileKey: 'default' },
      ],
    });
    mocks.collections.set('CandidateAnswer', {
      records: [
        {
          active: true,
          label: 'Why this role?',
          labelKey: 'why this role%3f',
          profileKey: 'default',
          value: 'Generic saved answer.',
        },
      ],
    });

    const state = await loadApplicationAnswersEditorState(
      {
        requiredAnswersJson: JSON.stringify({
          q_cover: 'Tailored application-specific answer.',
        }),
        requiredQuestionsJson: schemaJson(
          greenhouseSchema([
            {
              id: 'q_cover',
              label: 'Why this role?',
              required: true,
              type: 'textarea',
            },
          ]),
        ),
      },
      candidateSubject,
    );

    expect(state.questions[0]).toMatchObject({
      answered: true,
      source: 'application',
      value: 'Tailored application-specific answer.',
      inLibrary: true,
      savedForReuse: false,
    });
  });

  it('loads only the explicitly selected candidate profile', async () => {
    mocks.collections.set('CandidateProfile', {
      records: [
        {
          active: true,
          candidateProfileId: 'profile-other',
          id: 'profile-other',
          email: 'other@example.com',
          name: 'Other Person',
          profileKey: 'alt',
          updated_at: '2026-08-27T00:00:00.000Z',
        },
        {
          active: true,
          candidateProfileId: candidateSubject.profileId,
          id: candidateSubject.profileId,
          email: 'will@example.com',
          firstName: 'Example',
          isDefault: true,
          name: 'Example Candidate',
          profileKey: 'default',
          updated_at: '2026-08-01T00:00:00.000Z',
        },
      ],
    });
    mocks.collections.set('CandidateAnswer', { records: [] });

    const state = await loadApplicationAnswersEditorState(
      {
        requiredAnswersJson: '{}',
        requiredQuestionsJson: schemaJson(
          greenhouseSchema([
            { id: 'email', label: 'Email', required: true, type: 'input_text' },
          ]),
        ),
      },
      candidateSubject,
    );

    expect(state.questions[0]).toMatchObject({
      source: 'profile',
      value: 'will@example.com',
    });
  });

  it('returns an empty state without a schema', async () => {
    const state = await loadApplicationAnswersEditorState(
      {
        requiredAnswersJson: '{}',
        requiredQuestionsJson: '',
      },
      candidateSubject,
    );
    expect(state).toEqual({
      ats: '',
      hasSchema: false,
      questions: [],
      reusableAnswerCount: 0,
    });
  });
});

describe('candidate answer library privacy surface', () => {
  it('has no generic REST or admin CRUD surface anywhere', async () => {
    const { apiResourceClasses } = await import('./api-resources');
    const { resolveApiResource, resolveMcpToolClass } = await import(
      './api-exposure'
    );
    const { adminResources } = await import('$lib/admin/resources');

    expect(Object.values(apiResourceClasses)).not.toContain('CandidateAnswer');
    expect(Object.keys(apiResourceClasses)).not.toContain('candidateanswers');
    expect(resolveApiResource('candidateanswers')).toBeUndefined();
    expect(resolveApiResource('candidate_answers')).toBeUndefined();
    expect(resolveMcpToolClass('candidateanswer_list')).toBeUndefined();
    expect(
      adminResources.map(
        (resource: { className: string }) => resource.className,
      ),
    ).not.toContain('CandidateAnswer');
  });
});

describe('profile link records as LinkedIn and GitHub facts (#438)', () => {
  const blank = {
    email: '',
    firstName: '',
    fullName: '',
    githubUrl: '',
    lastName: '',
    linkedinUrl: '',
    location: '',
    phone: '',
    workAuthorization: '',
  };
  const linkSchema = greenhouseSchema([
    {
      id: 'q_linkedin',
      label: 'LinkedIn Profile',
      required: true,
      type: 'input_text',
    },
    { id: 'q_github', label: 'GitHub', required: true, type: 'input_text' },
  ]);
  const subject = {
    profileId: 'profile-1',
    tenantId: 'tenant-1',
    userId: 'user-1',
  };

  beforeEach(() => {
    mocks.collections.clear();
    mocks.collections.set('CandidateAnswer', { records: [] });
    mocks.collections.set('CandidateProfile', {
      records: [{ active: true, name: 'Example Candidate' }],
    });
    mocks.collections.set('CandidateProfileLink', {
      records: [
        {
          href: 'https://github.com/example-candidate',
          id: 'link-2',
          label: 'GitHub',
          sortOrder: 2,
        },
        {
          href: 'https://www.linkedin.com/in/example-candidate',
          id: 'link-1',
          label: 'LinkedIn',
          sortOrder: 1,
        },
        {
          href: 'https://example.com/portfolio',
          id: 'link-3',
          label: 'LinkedIn',
          sortOrder: 0,
        },
      ],
    });
  });

  it('fills a blank fact from a link on that provider’s host only', () => {
    expect(
      profileFactsWithLinks(blank, [
        { href: 'https://example.com/linkedin', label: 'LinkedIn' },
        { href: 'javascript:alert(1)', label: 'GitHub' },
        { href: 'https://github.com/second', id: 'b', sortOrder: 2 },
        { href: 'https://github.com/first', id: 'a', sortOrder: 1 },
      ]),
    ).toEqual({ ...blank, githubUrl: 'https://github.com/first' });
  });

  it('uses only links the résumé header shows', () => {
    expect(
      profileFactsWithLinks(
        blank,
        [
          {
            href: 'https://github.com/hidden-old',
            sortOrder: 0,
            useOnResume: false,
          },
          {
            href: 'https://www.linkedin.com/in/other-key',
            profileKey: 'contract',
            sortOrder: 0,
          },
          { href: 'https://github.com/current', sortOrder: 1 },
        ],
        'default',
      ),
    ).toEqual({ ...blank, githubUrl: 'https://github.com/current' });
  });

  it('keeps the profile’s own field when it is set', () => {
    expect(
      profileFactsWithLinks(
        { ...blank, githubUrl: 'https://github.com/from-profile' },
        [{ href: 'https://github.com/from-link' }],
      ).githubUrl,
    ).toBe('https://github.com/from-profile');
  });

  it('pre-fills the application’s answers from the link records', async () => {
    const application: Record<string, unknown> = {
      id: 'app-1',
      requiredAnswersJson: '{}',
      requiredQuestionsJson: schemaJson(linkSchema),
    };

    const result = await seedApplicationAnswersFromCandidateProfile(
      application,
      subject,
    );

    expect(result.seeded).toBe(2);
    expect(JSON.parse(String(application.requiredAnswersJson))).toEqual({
      q_github: 'https://github.com/example-candidate',
      q_linkedin: 'https://www.linkedin.com/in/example-candidate',
    });
  });

  it('shows the links as profile-prefilled in the answers editor', async () => {
    const state = await loadApplicationAnswersEditorState(
      {
        requiredAnswersJson: '{}',
        requiredQuestionsJson: schemaJson(linkSchema),
      },
      subject,
    );

    expect(
      state.questions.map((question) => [
        question.id,
        question.value,
        question.source,
      ]),
    ).toEqual([
      [
        'q_linkedin',
        'https://www.linkedin.com/in/example-candidate',
        'profile',
      ],
      ['q_github', 'https://github.com/example-candidate', 'profile'],
    ]);
  });

  it('reads only the selected profile’s links', async () => {
    mocks.collections.set('CandidateProfileLink', {
      records: [
        {
          candidateProfileId: 'profile-2',
          href: 'https://github.com/other-profile',
        },
        { href: 'https://github.com/other-user', ownerUserId: 'user-2' },
      ],
    });
    const application: Record<string, unknown> = {
      requiredAnswersJson: '{}',
      requiredQuestionsJson: schemaJson(linkSchema),
    };

    const result = await seedApplicationAnswersFromCandidateProfile(
      application,
      subject,
    );

    expect(result.seeded).toBe(0);
  });
});

describe('eligibility answers across wordings (#444)', () => {
  const emptyFacts = {
    email: '',
    firstName: '',
    fullName: '',
    githubUrl: '',
    lastName: '',
    linkedinUrl: '',
    location: '',
    phone: '',
    workAuthorization: '',
  };
  const savedAuthorized = {
    active: true,
    id: 'a1',
    label: 'Are you legally authorized to work in Canada?',
    profileKey: 'default',
    updated_at: '2026-09-01T00:00:00.000Z',
    value: 'Yes',
  };
  const savedSponsorship = {
    active: true,
    id: 'a2',
    label:
      'Will you now or in the future require sponsorship to work in Canada?',
    profileKey: 'default',
    updated_at: '2026-09-01T00:00:00.000Z',
    value: 'No',
  };

  function seed(
    rows: Record<string, unknown>[],
    questions: AtsFormSchema['questions'],
    schema: (
      questions: AtsFormSchema['questions'],
    ) => AtsFormSchema = greenhouseSchema,
    existingAnswers: Record<string, string> = {},
  ) {
    return seedApplicationAnswers({
      eligibilityAnswers: eligibilityAnswersFromLibrary(rows),
      existingAnswers,
      facts: emptyFacts,
      reusableAnswers: reusableAnswersFromLibrary(rows),
      schema: schema(questions),
    });
  }

  it('offers a saved answer to another wording of the same question and names its source', () => {
    const result = seed(
      [savedAuthorized],
      [
        {
          id: 'q1',
          label: 'Do you have the right to work in Canada?',
          required: true,
          type: 'input_text',
        },
      ],
    );
    expect(result.answers).toEqual({ q1: 'Yes' });
    expect(result.seededFrom).toEqual({ q1: 'library' });
    expect(result.seededFromLabel).toEqual({
      q1: 'Are you legally authorized to work in Canada?',
    });
  });

  it('never answers the opposite question, another country or an unknown wording', () => {
    const result = seed(
      [savedAuthorized],
      [
        {
          id: 'sponsorship',
          label: 'Do you require sponsorship to work in Canada?',
          required: true,
          type: 'input_text',
        },
        {
          id: 'other_country',
          label: 'Are you legally authorized to work in Germany?',
          required: true,
          type: 'input_text',
        },
        {
          id: 'no_country',
          label: 'Are you legally authorized to work?',
          required: true,
          type: 'input_text',
        },
        {
          id: 'more',
          label: 'Are you authorized to work in Canada? Please explain.',
          required: true,
          type: 'input_text',
        },
      ],
    );
    expect(result.answers).toEqual({});
    expect(result.seededFrom).toEqual({});
  });

  it('keeps authorization and sponsorship answers on their own questions', () => {
    const result = seed(
      [savedAuthorized, savedSponsorship],
      [
        {
          id: 'authorized',
          label: 'Do you have the legal right to work in Canada?',
          required: true,
          type: 'input_text',
        },
        {
          id: 'sponsorship',
          label:
            'Do you now or will you in the future require visa sponsorship to work in Canada?',
          required: true,
          type: 'input_text',
        },
      ],
    );
    expect(result.answers).toEqual({ authorized: 'Yes', sponsorship: 'No' });
  });

  it('seeds nothing for other wordings when two saved wordings disagree', () => {
    const rows = [
      savedAuthorized,
      {
        ...savedAuthorized,
        id: 'a3',
        label: 'Do you have the legal right to work in Canada?',
        value: 'No',
      },
    ];
    expect(eligibilityAnswersFromLibrary(rows)).toEqual({});
    const result = seed(rows, [
      {
        id: 'other',
        label: 'Do you have the right to work in Canada?',
        required: true,
        type: 'input_text',
      },
      {
        id: 'exact',
        label: 'Do you have the legal right to work in Canada?',
        required: true,
        type: 'input_text',
      },
    ]);
    // The exact label still gets its own saved answer.
    expect(result.answers).toEqual({ exact: 'No' });
    expect(result.seededFromLabel).toEqual({});
  });

  it('prefers the answer saved under the question own label', () => {
    const result = seed(
      [
        savedAuthorized,
        {
          ...savedAuthorized,
          id: 'a4',
          label: 'Do you have the legal right to work in Canada?',
          value: 'yes',
        },
      ],
      [
        {
          id: 'exact',
          label: 'Do you have the legal right to work in Canada?',
          required: true,
          type: 'input_text',
        },
      ],
    );
    expect(result.answers).toEqual({ exact: 'yes' });
    expect(result.seededFromLabel).toEqual({});
  });

  it('never replaces the application own answer', () => {
    const result = seed(
      [savedAuthorized],
      [
        {
          id: 'q1',
          label: 'Do you have the right to work in Canada?',
          required: true,
          type: 'input_text',
        },
      ],
      greenhouseSchema,
      { q1: 'No' },
    );
    expect(result.answers).toEqual({ q1: 'No' });
    expect(result.seededFrom).toEqual({});
  });

  it('ignores a saved value that is not a plain yes or no', () => {
    const rows = [{ ...savedAuthorized, value: 'Yes, as a citizen' }];
    expect(eligibilityAnswersFromLibrary(rows)).toEqual({});
  });

  it('offers nothing when one saved wording holds a qualified answer', () => {
    // A plain Yes under one wording and a qualified answer under another:
    // the qualified one says the plain one is not safe to pass on.
    const rows = [
      savedAuthorized,
      {
        ...savedAuthorized,
        id: 'a9',
        label: 'Do you have the legal right to work in Canada?',
        value: 'Yes, with a permit that ends next year',
      },
    ];
    expect(eligibilityAnswersFromLibrary(rows)).toEqual({});
    expect(
      seed(rows, [
        {
          id: 'q1',
          label: 'Do you have the right to work in Canada?',
          required: true,
          type: 'input_text',
        },
      ]).answers,
    ).toEqual({});
  });

  it('offers a Lever question an answer only when its input kind was recorded', () => {
    const leverSchema = (
      questions: AtsFormSchema['questions'],
    ): AtsFormSchema => ({ ...greenhouseSchema(questions), ats: 'lever' });
    const label = 'Do you have the right to work in Canada?';
    const yesNo = [
      { label: 'Yes', value: 'Yes' },
      { label: 'No', value: 'No' },
    ];
    const result = seed(
      [savedAuthorized],
      [
        // The page class alone: this could be a radio group or a select.
        { id: 'unknown', label, required: true, type: 'text' },
        { control: 'text', id: 'text', label, required: true, type: 'text' },
        {
          control: 'choice',
          id: 'radio',
          label,
          options: yesNo,
          required: true,
          type: 'text',
        },
        {
          control: 'choice',
          id: 'other',
          label,
          options: [
            { label: 'Fictional citizen', value: 'c' },
            { label: 'Fictional permit', value: 'p' },
          ],
          required: true,
          type: 'text',
        },
      ],
      leverSchema,
    );
    expect(result.answers).toEqual({ radio: 'Yes', text: 'Yes' });
  });

  it('uses only the newest active row of each saved label', () => {
    const rows = [
      { ...savedAuthorized, id: 'old', value: 'No' },
      {
        ...savedAuthorized,
        id: 'new',
        updated_at: '2026-09-02T00:00:00.000Z',
        value: 'Yes',
      },
      {
        ...savedAuthorized,
        active: false,
        id: 'revoked',
        label: 'Do you have the legal right to work in Canada?',
        updated_at: '2026-09-03T00:00:00.000Z',
        value: 'No',
      },
      // A row with no label is never guessed from its key.
      { active: true, id: 'legacy', labelKey: 'x', value: 'No' },
    ];
    expect(eligibilityAnswersFromLibrary(rows)).toEqual({
      'work_authorized:ca': {
        label: 'Are you legally authorized to work in Canada?',
        value: 'Yes',
      },
    });
  });

  it('leaves a choice question unanswered because its options are not recorded', () => {
    const result = seed(
      [savedAuthorized],
      [
        {
          id: 'select',
          label: 'Do you have the right to work in Canada?',
          required: true,
          type: 'multi_value_single_select',
        },
      ],
    );
    expect(result.answers).toEqual({});
  });

  it('gives a yes/no question type a plain Yes or No', () => {
    const ashbySchema = (questions: AtsFormSchema['questions']) => ({
      ...greenhouseSchema(questions),
      ats: 'ashby',
    });
    const result = seed(
      [{ ...savedAuthorized, value: 'yes' }],
      [
        {
          id: 'bool',
          label: 'Do you have the right to work in Canada?',
          required: true,
          type: 'Boolean',
        },
      ],
      ashbySchema,
    );
    expect(result.answers).toEqual({ bool: 'Yes' });
  });

  it('reuses a free-text country answer across wordings when they agree', () => {
    const rows = [
      {
        active: true,
        id: 'r1',
        label: 'Country of residence',
        updated_at: '2026-09-01T00:00:00.000Z',
        value: 'New Zealand',
      },
    ];
    const result = seed(rows, [
      {
        id: 'residence',
        label: 'Which country do you currently reside in?',
        required: true,
        type: 'input_text',
      },
      {
        id: 'citizenship',
        label: 'Country of citizenship',
        required: true,
        type: 'input_text',
      },
    ]);
    expect(result.answers).toEqual({ residence: 'New Zealand' });
  });

  it('shows the source question in the editor without claiming a saved copy for the new wording', async () => {
    mocks.collections.set('CandidateProfile', {
      records: [
        { active: true, name: 'Example Candidate', profileKey: 'default' },
      ],
    });
    mocks.collections.set('CandidateProfileLink', { records: [] });
    mocks.collections.set('CandidateAnswer', { records: [savedAuthorized] });

    const application = {
      requiredAnswersJson: '',
      requiredQuestionsJson: schemaJson(
        greenhouseSchema([
          {
            id: 'q1',
            label: 'Do you have the right to work in Canada?',
            required: true,
            type: 'input_text',
          },
          {
            id: 'q2',
            label: 'Are you legally authorized to work in Canada?',
            required: true,
            type: 'input_text',
          },
        ]),
      ),
    };
    const state = await loadApplicationAnswersEditorState(
      application,
      candidateSubject,
    );
    expect(state.questions[0]).toMatchObject({
      answered: false,
      inLibrary: false,
      libraryLabel: 'Are you legally authorized to work in Canada?',
      savedForReuse: false,
      source: 'library',
      value: 'Yes',
    });
    // The exact label is an ordinary library answer with no other source.
    expect(state.questions[1]).toMatchObject({
      inLibrary: true,
      libraryLabel: '',
      source: 'library',
      value: 'Yes',
    });

    const summary = await seedApplicationAnswersFromCandidateProfile(
      application,
      candidateSubject,
    );
    // Packet generation records the exact-label answer only. The other
    // wording stays a suggestion: unanswered until accepted on this form.
    expect(summary.seeded).toBe(1);
    expect(JSON.parse(application.requiredAnswersJson)).toEqual({ q2: 'Yes' });
    const after = await loadApplicationAnswersEditorState(
      application,
      candidateSubject,
    );
    expect(after.questions[0]).toMatchObject({
      answered: false,
      libraryLabel: 'Are you legally authorized to work in Canada?',
      suggested: true,
    });

    // Once the user accepts it, it is this application's own answer.
    application.requiredAnswersJson = JSON.stringify({ q1: 'Yes', q2: 'Yes' });
    const accepted = await loadApplicationAnswersEditorState(
      application,
      candidateSubject,
    );
    expect(accepted.questions[0]).toMatchObject({
      answered: true,
      libraryLabel: '',
      source: 'application',
      suggested: false,
    });
  });
});
