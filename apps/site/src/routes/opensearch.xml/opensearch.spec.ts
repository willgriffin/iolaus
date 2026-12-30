import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET } from './+server';

const get = () =>
  GET({ url: new URL('https://jobs.example/opensearch.xml') } as never);

describe('search plugin description', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('carries the configured app name, escaped', async () => {
    vi.stubEnv('SMRT_RUNTIME_PROFILE', 'self-hosted');
    vi.stubEnv('SMRT_APP_ID', 'example-jobs');
    vi.stubEnv('IOLAUS_WORKSPACE_MODE', 'shared');
    vi.stubEnv('IOLAUS_PUBLIC_SEARCH_ENABLED', 'true');
    vi.stubEnv('IOLAUS_APP_NAME', 'Jobs & <Co>');

    const body = await (await get()).text();

    expect(body).toContain('<ShortName>Jobs &amp; &lt;Co&gt;</ShortName>');
    expect(body).not.toContain('Iolaus');
  });
});
