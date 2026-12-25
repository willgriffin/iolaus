import { describe, expect, it, vi } from 'vitest';
import {
  ashbySubmitter,
  extractAshbyQuestions,
  extractAshbyQuestionsFromPosting,
  isAshbyFileQuestion,
  parseAshbyUrl,
} from './ashby.js';
import type { AtsFilePart, AtsFormSchema } from './types.js';

// A trimmed posting page: the embedded SSR payload with the application form
// definition Ashby's hosted board hydrates from. Mirrors the real shape
// (sections[].fields[].field {path,title,type} + isRequired).
function postingHtml(): string {
  const appData = {
    posting: {
      id: 'job-1',
      applicationForm: {
        formDefinition: {
          sections: [
            {
              fields: [
                {
                  field: {
                    id: 'f1',
                    path: '_systemfield_name',
                    title: 'Name',
                    type: 'String',
                  },
                  isRequired: true,
                },
                {
                  field: {
                    id: 'f2',
                    path: '_systemfield_resume',
                    title: 'Resume',
                    type: 'File',
                  },
                  isRequired: false,
                },
              ],
            },
            {
              fields: [
                {
                  field: {
                    id: 'f3',
                    path: 'abc-123',
                    title: 'Why this role?',
                    type: 'LongText',
                  },
                  isRequired: true,
                },
              ],
            },
          ],
        },
      },
      // A second form definition (survey) must NOT be picked up — only the
      // application form's questions are part of the schema.
      surveyForms: [{ formDefinition: { sections: [] } }],
    },
  };
  return `<!doctype html><script>window.__appData = ${JSON.stringify(
    appData,
  )};</script>`;
}

// The board's `ApiJobPosting` response, trimmed from a live capture of a public
// posting (2026-12-25): `applicationForm` is a rendered form whose sections
// hold `fieldEntries`, each with the same `field` definition the SSR payload
// used to embed.
function postingQueryResponse(): unknown {
  const entry = (
    path: string,
    title: string,
    type: string,
    isRequired: boolean,
    isHidden: boolean | null = null,
  ) => ({
    field: {
      id: `id-${path}`,
      path,
      humanReadablePath: '',
      title,
      isNullable: false,
      isMany: false,
      metadata: {},
      type,
      __autoSerializationID: `${type}Field`,
    },
    isRequired,
    isHidden,
  });
  return {
    data: {
      jobPosting: {
        id: 'job-1',
        applicationForm: {
          sections: [
            {
              isHidden: null,
              fieldEntries: [
                entry('_systemfield_name', 'Full Name', 'String', true),
                entry('_systemfield_resume', 'Resume', 'File', true),
                entry('41250ee7', 'LinkedIn Profile', 'String', true),
                entry('aa11', 'Internal routing', 'String', true, true),
                entry(
                  'bb22',
                  'Will you now or in the future require visa sponsorship?',
                  'Boolean',
                  true,
                ),
                entry(
                  'cc33',
                  'What are your pronouns? (Optional)',
                  'String',
                  false,
                ),
              ],
            },
            {
              isHidden: true,
              fieldEntries: [
                entry('dd44', 'Hidden section field', 'String', true),
              ],
            },
          ],
        },
      },
    },
  };
}

function htmlResponse(body: string, ok = true): Response {
  return {
    ok,
    text: async () => body,
  } as unknown as Response;
}

describe('parseAshbyUrl', () => {
  it('parses the canonical posting URL', () => {
    expect(
      parseAshbyUrl('https://jobs.ashbyhq.com/acme/7458d4e9-uuid'),
    ).toEqual({ boardToken: 'acme', jobId: '7458d4e9-uuid' });
  });

  it('ignores an /application suffix and query string', () => {
    expect(
      parseAshbyUrl('https://jobs.ashbyhq.com/acme/job-1/application?utm=x'),
    ).toEqual({ boardToken: 'acme', jobId: 'job-1' });
  });

  it('rejects lookalike hosts', () => {
    expect(
      parseAshbyUrl('https://jobs.ashbyhq.com.evil.com/acme/job-1'),
    ).toBeNull();
    expect(parseAshbyUrl('https://jobs.notashbyhq.com/acme/job-1')).toBeNull();
  });

  it('returns null when the job id is missing', () => {
    expect(parseAshbyUrl('https://jobs.ashbyhq.com/acme')).toBeNull();
  });

  it('returns null for malformed urls', () => {
    expect(parseAshbyUrl('not a url')).toBeNull();
  });
});

describe('ashbySubmitter.supports', () => {
  it('matches ashby case-insensitively and nothing else', () => {
    expect(ashbySubmitter.supports('ashby')).toBe(true);
    expect(ashbySubmitter.supports('Ashby')).toBe(true);
    expect(ashbySubmitter.supports('greenhouse')).toBe(false);
    expect(ashbySubmitter.supports('')).toBe(false);
  });
});

describe('ashbySubmitter.matchesUrl', () => {
  const schema: AtsFormSchema = {
    ats: 'ashby',
    boardToken: 'acme',
    jobId: 'job-1',
    fetchedAt: '2026-01-01T00:00:00.000Z',
    questions: [],
  };

  it('matches when board slug and job id agree with the URL', () => {
    expect(
      ashbySubmitter.matchesUrl(schema, 'https://jobs.ashbyhq.com/acme/job-1'),
    ).toBe(true);
  });

  it('rejects a different job id (stale schema)', () => {
    expect(
      ashbySubmitter.matchesUrl(schema, 'https://jobs.ashbyhq.com/acme/job-9'),
    ).toBe(false);
  });

  it('rejects a different board slug', () => {
    expect(
      ashbySubmitter.matchesUrl(schema, 'https://jobs.ashbyhq.com/other/job-1'),
    ).toBe(false);
  });

  it('rejects an unparseable URL', () => {
    expect(ashbySubmitter.matchesUrl(schema, 'not a url')).toBe(false);
  });
});

describe('extractAshbyQuestions', () => {
  it('flattens all application-form sections into questions', () => {
    expect(extractAshbyQuestions(postingHtml())).toEqual([
      {
        id: '_systemfield_name',
        label: 'Name',
        required: true,
        type: 'String',
      },
      {
        id: '_systemfield_resume',
        label: 'Resume',
        required: false,
        type: 'File',
      },
      {
        id: 'abc-123',
        label: 'Why this role?',
        required: true,
        type: 'LongText',
      },
    ]);
  });

  it('returns null when there is no embedded application form', () => {
    expect(extractAshbyQuestions('<html>no app data</html>')).toBeNull();
    expect(extractAshbyQuestions(undefined)).toBeNull();
    expect(extractAshbyQuestions('')).toBeNull();
  });
});

describe('extractAshbyQuestionsFromPosting', () => {
  it('maps visible field entries and skips hidden ones', () => {
    expect(extractAshbyQuestionsFromPosting(postingQueryResponse())).toEqual([
      {
        id: '_systemfield_name',
        label: 'Full Name',
        required: true,
        type: 'String',
      },
      {
        id: '_systemfield_resume',
        label: 'Resume',
        required: true,
        type: 'File',
      },
      {
        id: '41250ee7',
        label: 'LinkedIn Profile',
        required: true,
        type: 'String',
      },
      {
        id: 'bb22',
        label: 'Will you now or in the future require visa sponsorship?',
        required: true,
        type: 'Boolean',
      },
      {
        id: 'cc33',
        label: 'What are your pronouns? (Optional)',
        required: false,
        type: 'String',
      },
    ]);
  });

  it('returns null when the posting has no application form', () => {
    expect(extractAshbyQuestionsFromPosting(null)).toBeNull();
    expect(
      extractAshbyQuestionsFromPosting({ data: { jobPosting: null } }),
    ).toBeNull();
    expect(
      extractAshbyQuestionsFromPosting({ errors: [{ message: 'nope' }] }),
    ).toBeNull();
  });
});

describe('ashbySubmitter.fetchFormSchema', () => {
  it('falls back to the board query when the page embeds no form', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(htmlResponse('<html>no form</html>'))
      .mockResolvedValueOnce(
        htmlResponse(JSON.stringify(postingQueryResponse())),
      );

    const schema = await ashbySubmitter.fetchFormSchema({
      applyUrl: 'https://jobs.ashbyhq.com/acme/job-1/application',
      fetchImpl,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const [url, init] = fetchImpl.mock.calls[1];
    expect(url).toBe(
      'https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiJobPosting',
    );
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect(JSON.parse(init.body).variables).toEqual({
      jobPostingId: 'job-1',
      organizationHostedJobsPageName: 'acme',
    });
    expect(schema?.boardToken).toBe('acme');
    expect(schema?.jobId).toBe('job-1');
    expect(schema?.questions.map((q) => q.id)).toEqual([
      '_systemfield_name',
      '_systemfield_resume',
      '41250ee7',
      'bb22',
      'cc33',
    ]);
  });

  it('falls back to the board query when the posting page request fails', async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(
        htmlResponse(JSON.stringify(postingQueryResponse())),
      );

    const schema = await ashbySubmitter.fetchFormSchema({
      applyUrl: 'https://jobs.ashbyhq.com/acme/job-1',
      fetchImpl,
    });

    expect(schema?.questions).toHaveLength(5);
  });

  it('does not accept an empty board result as a schema', async () => {
    // No visible fields, or field keys the adapter no longer recognizes, must
    // read as "schema unknown", never as "the form asks nothing".
    const emptyForm = {
      data: {
        jobPosting: {
          applicationForm: {
            sections: [{ fieldEntries: [{ field: { renamed: 'x' } }] }],
          },
        },
      },
    };
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(htmlResponse('<html>no form</html>'))
      .mockResolvedValueOnce(htmlResponse(JSON.stringify(emptyForm)));

    await expect(
      ashbySubmitter.fetchFormSchema({
        applyUrl: 'https://jobs.ashbyhq.com/acme/job-1',
        fetchImpl,
      }),
    ).resolves.toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('returns null when the board query is refused', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(htmlResponse('<html>no form</html>'))
      .mockResolvedValueOnce(htmlResponse('forbidden', false));

    await expect(
      ashbySubmitter.fetchFormSchema({
        applyUrl: 'https://jobs.ashbyhq.com/acme/job-1',
        fetchImpl,
      }),
    ).resolves.toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('returns null when neither source yields a form', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(htmlResponse('<html>no form</html>'))
      .mockRejectedValueOnce(new Error('network'));

    await expect(
      ashbySubmitter.fetchFormSchema({
        applyUrl: 'https://jobs.ashbyhq.com/acme/job-1',
        fetchImpl,
      }),
    ).resolves.toBeNull();
  });

  it('fetches the posting page and maps the embedded form definition', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(htmlResponse(postingHtml()));

    const schema = await ashbySubmitter.fetchFormSchema({
      applyUrl: 'https://jobs.ashbyhq.com/acme/job-1/application',
      fetchImpl,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    // Normalizes to the canonical posting page (drops /application + query).
    expect(fetchImpl.mock.calls[0][0]).toBe(
      'https://jobs.ashbyhq.com/acme/job-1',
    );
    expect(schema?.ats).toBe('ashby');
    expect(schema?.boardToken).toBe('acme');
    expect(schema?.jobId).toBe('job-1');
    expect(schema?.questions.map((q) => q.id)).toEqual([
      '_systemfield_name',
      '_systemfield_resume',
      'abc-123',
    ]);
  });

  it('returns null when the URL is not ashby', async () => {
    const fetchImpl = vi.fn();
    const schema = await ashbySubmitter.fetchFormSchema({
      applyUrl: 'https://boards.greenhouse.io/acme/jobs/1',
      fetchImpl,
    });
    expect(schema).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('returns null on a non-ok response', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(htmlResponse('forbidden', false));
    const schema = await ashbySubmitter.fetchFormSchema({
      applyUrl: 'https://jobs.ashbyhq.com/acme/job-1',
      fetchImpl,
    });
    expect(schema).toBeNull();
  });

  it('returns null when the page has no embedded form', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(htmlResponse('<html>no form</html>'));
    const schema = await ashbySubmitter.fetchFormSchema({
      applyUrl: 'https://jobs.ashbyhq.com/acme/job-1',
      fetchImpl,
    });
    expect(schema).toBeNull();
  });
});

describe('ashbySubmitter.buildSubmissionPayload', () => {
  const schema: AtsFormSchema = {
    ats: 'ashby',
    boardToken: 'acme',
    jobId: 'job-1',
    fetchedAt: '2026-01-01T00:00:00.000Z',
    questions: [
      {
        id: '_systemfield_name',
        label: 'Name',
        required: true,
        type: 'String',
      },
      {
        id: '_systemfield_resume',
        label: 'Resume',
        required: false,
        type: 'File',
      },
      { id: 'abc-123', label: 'Why?', required: true, type: 'LongText' },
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
    const payload = ashbySubmitter.buildSubmissionPayload({
      schema,
      answers: { _systemfield_name: 'Ada', 'abc-123': 'Because.' },
      resume,
    });

    expect(payload.endpoint).toBe(
      'https://jobs.ashbyhq.com/acme/job-1/application',
    );
    expect(payload.method).toBe('POST');
    expect(payload.fields).toEqual([
      { name: '_systemfield_name', value: 'Ada' },
      { name: 'abc-123', value: 'Because.' },
    ]);
    expect(payload.files).toEqual([resume]);
  });

  it('emits empty values for unanswered scalar questions (never invents)', () => {
    const payload = ashbySubmitter.buildSubmissionPayload({
      schema,
      answers: { _systemfield_name: 'Ada' },
      resume,
    });
    const why = payload.fields.find((f) => f.name === 'abc-123');
    expect(why?.value).toBe('');
  });
});

describe('ashbySubmitter.submit', () => {
  it('refuses live submission until certified', async () => {
    const payload = ashbySubmitter.buildSubmissionPayload({
      schema: {
        ats: 'ashby',
        boardToken: 'acme',
        jobId: 'job-1',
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
    const result = await ashbySubmitter.submit(payload);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.kind).toBe('failed');
  });
});

describe('isAshbyFileQuestion', () => {
  it('identifies file questions', () => {
    expect(isAshbyFileQuestion('File')).toBe(true);
    expect(isAshbyFileQuestion('String')).toBe(false);
  });
});
