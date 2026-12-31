import { describe, expect, it, vi } from 'vitest';
import {
  extractLeverQuestions,
  isLeverFileQuestion,
  leverSubmitter,
  parseLeverUrl,
} from './lever.js';
import type { AtsFilePart, AtsFormSchema } from './types.js';

// A trimmed Lever apply page. Mirrors the real markup: one
// `<li class="application-question …">` per field, a `.application-label`
// (with a `<span class="required">✱</span>` marker on required fields), and the
// wire field `name`. The checkbox block nests its own `<li class="column">`s —
// the parser must NOT split on those.
function applyHtml(): string {
  return `<!doctype html><form class="application-form">
    <li class="application-question resume"><label><div class="application-label">Resume/CV <span class="required">✱</span></div><div class="application-field"><input type="file" name="resume" required></div></label></li>
    <li class="application-question"><label><div class="application-label">Full name<span class="required">✱</span></div><div class="application-field"><input type="text" name="name" required></div></label></li>
    <li class="application-question"><label><div class="application-label">Email<span class="required">✱</span></div><div class="application-field"><input type="text" name="email" required></div></label></li>
    <li class="application-question"><div class="application-label multiple-select">Pronouns</div><div class="application-field"><ul><li class="column"><label><input type="checkbox" name="pronouns" value="He/him"><span>He/him</span></label></li><li class="column"><label><input type="checkbox" name="pronouns" value="She/her"><span>She/her</span></label></li></ul></div></li>
    <li class="application-question"><div class="application-label">What is your age range? <span class="required">✱</span></div><div class="application-field"><input type="text" name="surveysResponses[8dfb][responses][field0]" required></div></li>
    <button class="posting-btn-submit">Submit</button>
  </form>`;
}

function htmlResponse(body: string, ok = true): Response {
  return {
    ok,
    text: async () => body,
  } as unknown as Response;
}

describe('parseLeverUrl', () => {
  it('parses the canonical hosted URL', () => {
    expect(parseLeverUrl('https://jobs.lever.co/acme/uuid-1')).toEqual({
      boardToken: 'acme',
      jobId: 'uuid-1',
    });
  });

  it('ignores an /apply suffix and query string', () => {
    expect(
      parseLeverUrl('https://jobs.lever.co/acme/uuid-1/apply?source=x'),
    ).toEqual({ boardToken: 'acme', jobId: 'uuid-1' });
  });

  it('rejects lookalike hosts', () => {
    expect(parseLeverUrl('https://jobs.lever.co.evil.com/acme/1')).toBeNull();
    expect(parseLeverUrl('https://jobs.notlever.co/acme/1')).toBeNull();
  });

  it('returns null when the job id is missing', () => {
    expect(parseLeverUrl('https://jobs.lever.co/acme')).toBeNull();
  });

  it('returns null for malformed urls', () => {
    expect(parseLeverUrl('not a url')).toBeNull();
  });
});

describe('leverSubmitter.supports', () => {
  it('matches lever case-insensitively and nothing else', () => {
    expect(leverSubmitter.supports('lever')).toBe(true);
    expect(leverSubmitter.supports('Lever')).toBe(true);
    expect(leverSubmitter.supports('greenhouse')).toBe(false);
    expect(leverSubmitter.supports('')).toBe(false);
  });
});

describe('leverSubmitter.matchesUrl', () => {
  const schema: AtsFormSchema = {
    ats: 'lever',
    boardToken: 'acme',
    jobId: 'uuid-1',
    fetchedAt: '2026-01-01T00:00:00.000Z',
    questions: [],
  };

  it('matches when board slug and job id agree with the URL', () => {
    expect(
      leverSubmitter.matchesUrl(schema, 'https://jobs.lever.co/acme/uuid-1'),
    ).toBe(true);
  });

  it('rejects a different job id (stale schema)', () => {
    expect(
      leverSubmitter.matchesUrl(schema, 'https://jobs.lever.co/acme/uuid-9'),
    ).toBe(false);
  });

  it('rejects a different board slug', () => {
    expect(
      leverSubmitter.matchesUrl(schema, 'https://jobs.lever.co/other/uuid-1'),
    ).toBe(false);
  });

  it('rejects an unparseable URL', () => {
    expect(leverSubmitter.matchesUrl(schema, 'not a url')).toBe(false);
  });
});

describe('extractLeverQuestions', () => {
  it('reads one field per application-question block, incl. nested checkbox blocks', () => {
    expect(extractLeverQuestions(applyHtml())).toEqual([
      { id: 'resume', label: 'Resume/CV', required: true, type: 'resume' },
      {
        control: 'text',
        id: 'name',
        label: 'Full name',
        required: true,
        type: 'text',
      },
      {
        control: 'text',
        id: 'email',
        label: 'Email',
        required: true,
        type: 'text',
      },
      // Nested <li class="column"> must not create extra questions.
      { id: 'pronouns', label: 'Pronouns', required: false, type: 'text' },
      {
        control: 'text',
        id: 'surveysResponses[8dfb][responses][field0]',
        label: 'What is your age range?',
        required: true,
        type: 'text',
      },
    ]);
  });

  it('reads a question’s control only from fields carrying its own name', () => {
    const questions = extractLeverQuestions(
      `<form><li class="application-question custom-question"><div class="application-label">Fictional last question</div><div class="application-field"><input type="text" name="cards[a][field0]" data-type="radio"></div></li></ul>
        <input type="hidden" name="fictionalToken" value="x">
        <label><input type="checkbox" name="consent[marketing]" value="1"></label>
        <select name="fictionalRegion"><option value="a">Fictional a</option></select>
      </form>`,
    );
    expect(questions).toEqual([
      {
        control: 'text',
        id: 'cards[a][field0]',
        label: 'Fictional last question',
        required: false,
        type: 'custom-question',
      },
    ]);
  });

  it('leaves a multiple select without a control', () => {
    expect(
      extractLeverQuestions(
        '<form><li class="application-question"><div class="application-label">Fictional several</div><div class="application-field"><select name="q" multiple><option value="a">Fictional a</option></select></div></li></form>',
      )?.[0],
    ).toEqual({
      id: 'q',
      label: 'Fictional several',
      required: false,
      type: 'text',
    });
  });

  it('records the input kind and the options of single-choice blocks', () => {
    const block = (inner: string) =>
      `<li class="application-question custom-question"><div class="application-label">Fictional question</div><div class="application-field">${inner}</div></li>`;
    const questions = extractLeverQuestions(
      `<form>${[
        block(
          '<ul><li><label><input type="radio" name="cards[a][field0]" value="Yes"><span>Yes</span></label></li><li><label><input type="radio" name="cards[a][field0]" value="No"><span>No</span></label></li></ul>',
        ),
        block(
          '<select name="cards[a][field1]"><option value="">Select…</option><option value="Fictional one">Fictional one</option><option value="Fictional &amp; two">Fictional &amp; two</option></select>',
        ),
        block('<textarea name="cards[a][field2]"></textarea>'),
        block('<input type="email" name="cards[a][field3]">'),
        block(
          '<ul><li><label><input type="checkbox" name="cards[a][field4]" value="One"></label></li></ul>',
        ),
      ].join('')}</form>`,
    );
    expect(
      (questions ?? []).map(({ control, options }) => ({ control, options })),
    ).toEqual([
      {
        control: 'choice',
        options: [
          { label: 'Yes', value: 'Yes' },
          { label: 'No', value: 'No' },
        ],
      },
      {
        control: 'choice',
        options: [
          { label: 'Fictional one', value: 'Fictional one' },
          { label: 'Fictional & two', value: 'Fictional & two' },
        ],
      },
      { control: 'long_text', options: undefined },
      { control: 'email', options: undefined },
      // Several values can be ticked: left as it was, edited as text.
      { control: undefined, options: undefined },
    ]);
  });

  it('returns null when there are no question blocks', () => {
    expect(extractLeverQuestions('<html>no form</html>')).toBeNull();
    expect(extractLeverQuestions(undefined)).toBeNull();
    expect(extractLeverQuestions('')).toBeNull();
  });
});

describe('leverSubmitter.fetchFormSchema', () => {
  it('fetches the apply page and maps the question blocks', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(htmlResponse(applyHtml()));

    const schema = await leverSubmitter.fetchFormSchema({
      applyUrl: 'https://jobs.lever.co/acme/uuid-1',
      fetchImpl,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    // Normalizes to the canonical apply page.
    expect(fetchImpl.mock.calls[0][0]).toBe(
      'https://jobs.lever.co/acme/uuid-1/apply',
    );
    expect(schema?.ats).toBe('lever');
    expect(schema?.boardToken).toBe('acme');
    expect(schema?.jobId).toBe('uuid-1');
    expect(schema?.questions.map((q) => q.id)).toEqual([
      'resume',
      'name',
      'email',
      'pronouns',
      'surveysResponses[8dfb][responses][field0]',
    ]);
  });

  it('returns null when the URL is not lever', async () => {
    const fetchImpl = vi.fn();
    const schema = await leverSubmitter.fetchFormSchema({
      applyUrl: 'https://jobs.ashbyhq.com/acme/1',
      fetchImpl,
    });
    expect(schema).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('returns null on a non-ok response', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(htmlResponse('forbidden', false));
    const schema = await leverSubmitter.fetchFormSchema({
      applyUrl: 'https://jobs.lever.co/acme/uuid-1',
      fetchImpl,
    });
    expect(schema).toBeNull();
  });

  it('returns null when the apply page has no question blocks', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(htmlResponse('<html>no form</html>'));
    const schema = await leverSubmitter.fetchFormSchema({
      applyUrl: 'https://jobs.lever.co/acme/uuid-1',
      fetchImpl,
    });
    expect(schema).toBeNull();
  });
});

describe('leverSubmitter.buildSubmissionPayload', () => {
  const schema: AtsFormSchema = {
    ats: 'lever',
    boardToken: 'acme',
    jobId: 'uuid-1',
    fetchedAt: '2026-01-01T00:00:00.000Z',
    questions: [
      { id: 'resume', label: 'Resume/CV', required: true, type: 'resume' },
      { id: 'name', label: 'Full name', required: true, type: 'text' },
      {
        id: 'surveysResponses[8dfb][responses][field0]',
        label: 'Why?',
        required: true,
        type: 'text',
      },
    ],
  };
  const resume: AtsFilePart = {
    fieldName: 'resume',
    filename: 'resume.pdf',
    contentType: 'application/pdf',
    byteLength: 1024,
    present: true,
  };

  it('maps scalar answers and excludes file questions from fields', () => {
    const payload = leverSubmitter.buildSubmissionPayload({
      schema,
      answers: {
        name: 'Ada',
        'surveysResponses[8dfb][responses][field0]': 'Because.',
      },
      resume,
    });

    expect(payload.endpoint).toBe('https://jobs.lever.co/acme/uuid-1/apply');
    expect(payload.method).toBe('POST');
    expect(payload.fields).toEqual([
      { name: 'name', value: 'Ada' },
      { name: 'surveysResponses[8dfb][responses][field0]', value: 'Because.' },
    ]);
    expect(payload.files).toEqual([resume]);
  });

  it('emits empty values for unanswered scalar questions (never invents)', () => {
    const payload = leverSubmitter.buildSubmissionPayload({
      schema,
      answers: { name: 'Ada' },
      resume,
    });
    const survey = payload.fields.find(
      (f) => f.name === 'surveysResponses[8dfb][responses][field0]',
    );
    expect(survey?.value).toBe('');
  });
});

describe('leverSubmitter.submit', () => {
  it('refuses live submission until certified', async () => {
    const payload = leverSubmitter.buildSubmissionPayload({
      schema: {
        ats: 'lever',
        boardToken: 'acme',
        jobId: 'uuid-1',
        fetchedAt: '2026-01-01T00:00:00.000Z',
        questions: [],
      },
      answers: {},
      resume: {
        fieldName: 'resume',
        filename: 'resume.pdf',
        contentType: 'application/pdf',
        byteLength: 0,
        present: false,
      },
    });
    const result = await leverSubmitter.submit(payload);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.kind).toBe('failed');
  });
});

describe('isLeverFileQuestion', () => {
  it('identifies file questions', () => {
    expect(isLeverFileQuestion('resume')).toBe(true);
    expect(isLeverFileQuestion('text')).toBe(false);
  });
});
