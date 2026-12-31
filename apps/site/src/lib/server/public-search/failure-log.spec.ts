import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  budget: vi.fn(async (): Promise<number> => 599),
}));
vi.mock('../app-config.js', () => ({ isSharedHosted: () => true }));
vi.mock('./index.js', () => ({
  consumePublicSearchBudget: mocks.budget,
  PublicSearchError: class PublicSearchError extends Error {
    constructor(
      public status: number,
      message: string,
      public limit?: string,
    ) {
      super(message);
    }
  },
}));

import {
  describePublicCatalogFailure,
  logPublicCatalogFailure,
  logPublicCatalogRefusal,
  resetPublicCatalogFailureLog,
} from './failure-log.js';
import { publicResponse } from './http.js';
import { PublicSearchError } from './index.js';
import { preparePublicPage } from './page.js';

/** A driver failure shaped like the ones a database client raises. */
function driverFailure() {
  class DatabaseError extends Error {
    code = 'DATABASE_ERROR';
  }
  const tls = Object.assign(new Error('certificate has expired'), {
    code: 'CERT_HAS_EXPIRED',
  });
  return new DatabaseError(
    'Failed to execute raw query on postgresql://reader:hunter2@db.internal.example:5432/app: certificate has expired, code=CERT_HAS_EXPIRED',
    { cause: tls },
  );
}

let logged: string[];
let warned: string[];
let consoleError: ReturnType<typeof vi.spyOn>;
let consoleWarn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  process.env.IOLAUS_PUBLIC_SEARCH_ENABLED = 'true';
  resetPublicCatalogFailureLog();
  mocks.budget.mockReset();
  mocks.budget.mockResolvedValue(599);
  logged = [];
  consoleError = vi
    .spyOn(console, 'error')
    .mockImplementation((line: unknown) => {
      logged.push(String(line));
    });
});
beforeEach(() => {
  warned = [];
  consoleWarn = vi
    .spyOn(console, 'warn')
    .mockImplementation((line: unknown) => {
      warned.push(String(line));
    });
});
afterEach(() => {
  consoleError.mockRestore();
  consoleWarn.mockRestore();
});

describe('describePublicCatalogFailure', () => {
  it('keeps class names and error codes, and nothing else from the message', () => {
    const failure = describePublicCatalogFailure(driverFailure());

    expect(failure).toEqual({
      codes: ['CERT_HAS_EXPIRED', 'DATABASE_ERROR'],
      errors: ['DatabaseError', 'Error'],
      messageCodes: [],
    });
    expect(JSON.stringify(failure)).not.toMatch(
      /hunter2|reader|internal\.example|postgres|5432/,
    );
  });

  it('ignores codes that are not plain tokens and stops on a cause cycle', () => {
    const looping: Error & { cause?: unknown; code?: unknown } = new Error('x');
    looping.code = 'has spaces and://slashes';
    looping.cause = looping;

    const failure = describePublicCatalogFailure(looping);

    expect(failure.codes).toEqual([]);
    expect(failure.errors).toHaveLength(5);
    expect(describePublicCatalogFailure('offline')).toEqual({
      codes: [],
      errors: ['string'],
      messageCodes: [],
    });
    expect(describePublicCatalogFailure(undefined).errors).toEqual([]);
  });
});

describe('logPublicCatalogFailure', () => {
  it('prints one line per cause per minute and counts the repeats', () => {
    const lines: string[] = [];
    const log = (line: string) => lines.push(line);
    const failure = driverFailure();

    logPublicCatalogFailure('page', 503, failure, 1_000, log);
    logPublicCatalogFailure('page', 503, failure, 2_000, log);
    logPublicCatalogFailure('page', 503, failure, 30_000, log);
    logPublicCatalogFailure('page', 503, failure, 62_000, log);

    expect(lines.map((line) => JSON.parse(line))).toEqual([
      {
        codes: ['CERT_HAS_EXPIRED', 'DATABASE_ERROR'],
        errors: ['DatabaseError', 'Error'],
        event: 'public_catalog.unavailable',
        messageCodes: [],
        repeatsSinceLastLine: 0,
        status: 503,
        where: 'page',
      },
      expect.objectContaining({ repeatsSinceLastLine: 2 }),
    ]);
  });

  it('reads a code a driver folded into its message, without letting message text multiply lines', () => {
    const lines: string[] = [];
    const log = (line: string) => lines.push(line);
    const folded = (text: string) =>
      Object.assign(new Error(text), { code: 'DATABASE_ERROR' });

    logPublicCatalogFailure(
      'page',
      503,
      folded(
        `connect failed, code=CERT_HAS_EXPIRED ${Array.from({ length: 50 }, (_, index) => `code=TOKEN_${index}`).join(' ')}`,
      ),
      1_000,
      log,
    );
    for (let index = 0; index < 30; index += 1)
      logPublicCatalogFailure(
        'page',
        503,
        folded(`near "code=ECHOED_${index}"`),
        2_000 + index,
        log,
      );

    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({
      codes: ['DATABASE_ERROR'],
      messageCodes: ['CERT_HAS_EXPIRED', 'TOKEN_0', 'TOKEN_1', 'TOKEN_2'],
    });
  });

  it('never throws on an error that cannot be inspected', () => {
    const hostile = Object.defineProperty(new Error('x'), 'code', {
      get() {
        throw new Error('unreadable');
      },
    });
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    const lines: string[] = [];

    for (const value of [hostile, proxy, null, undefined, Symbol('s')])
      expect(() =>
        logPublicCatalogFailure('api', 503, value, 1_000, (line) =>
          lines.push(line),
        ),
      ).not.toThrow();
  });

  it('says nothing about a refused or rate-limited request', () => {
    const lines: string[] = [];
    for (const status of [400, 404, 429])
      logPublicCatalogFailure('api', status, new Error('x'), 1_000, (line) =>
        lines.push(line),
      );

    expect(lines).toEqual([]);
  });
});

describe('public catalog error paths', () => {
  it('logs the cause when a page cannot spend from the shared budget', async () => {
    mocks.budget.mockRejectedValue(driverFailure());

    await expect(preparePublicPage(vi.fn())).rejects.toMatchObject({
      status: 503,
    });

    expect(logged).toHaveLength(1);
    expect(JSON.parse(logged[0])).toMatchObject({
      codes: ['CERT_HAS_EXPIRED', 'DATABASE_ERROR'],
      status: 503,
      where: 'page',
    });
    expect(logged[0]).not.toMatch(/hunter2|internal\.example/);
  });

  it('logs the cause when the API fails, with the response still free of detail', async () => {
    const response = await publicResponse(
      new Request('https://example.test'),
      1,
      () => {
        throw driverFailure();
      },
    );

    expect(response.status).toBe(503);
    expect(await response.text()).not.toMatch(/CERT|hunter2|internal/);
    expect(JSON.parse(logged[0])).toMatchObject({
      codes: ['CERT_HAS_EXPIRED', 'DATABASE_ERROR'],
      where: 'api',
    });
  });

  it('names the limit when the budget is simply spent, as a refusal and not a failure', async () => {
    mocks.budget.mockRejectedValue(
      new PublicSearchError(429, 'Retry later.', 'shared_budget'),
    );

    for (let attempt = 0; attempt < 3; attempt += 1)
      await expect(preparePublicPage(vi.fn())).rejects.toMatchObject({
        status: 429,
      });

    expect(logged).toEqual([]);
    // One line for the minute, whatever the number of refusals.
    expect(warned.map((line) => JSON.parse(line))).toEqual([
      {
        event: 'public_catalog.refused',
        limit: 'shared_budget',
        repeatsSinceLastLine: 0,
        where: 'page',
      },
    ]);
  });

  it('names the request guard when the API refuses on its own count', async () => {
    // The guard counts by the minute: hold the clock inside one.
    vi.useFakeTimers({ now: Date.now() + 3_600_000, toFake: ['Date'] });
    let last = new Response();
    try {
      for (let request = 0; request < 62; request += 1)
        last = await publicResponse(
          new Request('https://example.test/?q=private+words'),
          1,
          () => ({}),
        );
    } finally {
      vi.useRealTimers();
    }

    expect(last.status).toBe(429);
    expect(warned).toHaveLength(1);
    expect(JSON.parse(warned[0])).toMatchObject({
      limit: 'request_guard',
      where: 'api',
    });
    // No address, query or user detail.
    expect(warned[0]).not.toMatch(/example\.test|private/);
  });
});

describe('logPublicCatalogRefusal', () => {
  it('prints one line per surface and limit per minute and counts the repeats', () => {
    const lines: string[] = [];
    const log = (line: string) => lines.push(line);
    const spent = new PublicSearchError(429, 'x', 'shared_budget');

    logPublicCatalogRefusal('page', spent, 1_000, log);
    logPublicCatalogRefusal('page', spent, 2_000, log);
    logPublicCatalogRefusal('api', spent, 3_000, log);
    logPublicCatalogRefusal('page', spent, 62_000, log);

    expect(lines.map((line) => JSON.parse(line))).toEqual([
      expect.objectContaining({ repeatsSinceLastLine: 0, where: 'page' }),
      expect.objectContaining({ repeatsSinceLastLine: 0, where: 'api' }),
      expect.objectContaining({ repeatsSinceLastLine: 1, where: 'page' }),
    ]);
  });

  it('writes only a plain limit name, never text from the error', () => {
    const lines: string[] = [];
    for (const limit of [undefined, 'has spaces and detail', 42])
      logPublicCatalogRefusal(
        'api',
        Object.assign(new Error('secret detail'), { limit }),
        1_000,
        (line) => lines.push(line),
      );

    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({ limit: 'unknown' });
    expect(lines[0]).not.toMatch(/secret|detail/);
  });
});

describe('a signed-in visitor on a public page (#467)', () => {
  const signedIn = {
    user: { id: 'user-1' },
    workspaceSubject: { userId: 'user-1' },
  };

  it('does not spend the anonymous budget, so an empty budget does not refuse them', async () => {
    mocks.budget.mockRejectedValue(
      new PublicSearchError(429, 'Retry later.', 'shared_budget'),
    );
    const setHeaders = vi.fn();

    await expect(
      preparePublicPage(setHeaders, 3, signedIn),
    ).resolves.toBeUndefined();

    expect(mocks.budget).not.toHaveBeenCalled();
    expect(setHeaders).toHaveBeenCalledWith({
      'cache-control': 'private, no-store',
    });
    expect(warned).toEqual([]);
  });

  it.each([
    ['no session', undefined],
    ['an empty session', {}],
    // An expired or invalid cookie leaves no verified user or workspace.
    ['a user without a workspace', { user: { id: 'user-1' } }],
    ['a workspace without a user', { workspaceSubject: { userId: 'user-1' } }],
    ['cleared values', { user: null, workspaceSubject: null }],
  ])('counts %s as anonymous', async (_name, locals) => {
    await preparePublicPage(vi.fn(), 3, locals);

    expect(mocks.budget).toHaveBeenCalledWith(3);
  });

  it('still answers not found for a signed-in visitor when the catalog is off', async () => {
    process.env.IOLAUS_PUBLIC_SEARCH_ENABLED = 'false';

    await expect(preparePublicPage(vi.fn(), 3, signedIn)).rejects.toMatchObject(
      { status: 404 },
    );
  });
});
