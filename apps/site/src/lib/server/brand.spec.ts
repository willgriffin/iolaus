import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '../../routes/brand/[version]/[file]/+server';
import { getBrand, getBrandFiles, readBrandFiles } from './brand';

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'brand-'));
});
afterEach(() => {
  rmSync(directory, { force: true, recursive: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const request = (version: string, file: string) =>
  GET({ params: { version, file } } as unknown as Parameters<typeof GET>[0]);

describe('brand folder', () => {
  it('keeps the built-in look when unset', async () => {
    vi.stubEnv('IOLAUS_BRAND_DIR', '');
    expect(getBrandFiles()).toBeNull();
    expect(getBrand()).toBeNull();
    expect((await request('x', 'brand.css')).status).toBe(404);
  });

  it('serves only known files and versions their addresses', async () => {
    writeFileSync(join(directory, 'brand.css'), ':root{}');
    writeFileSync(join(directory, 'body-font.woff2'), 'font');
    writeFileSync(join(directory, 'notes.txt'), 'private');
    writeFileSync(join(directory, 'constructor'), 'private');
    mkdirSync(join(directory, 'logo.svg'));
    vi.stubEnv('IOLAUS_BRAND_DIR', directory);

    const files = getBrandFiles();
    expect([...(files?.files.keys() ?? [])]).toEqual([
      'body-font.woff2',
      'brand.css',
    ]);
    const version = files?.version ?? '';
    expect(getBrand()).toEqual({
      favicon: null,
      logo: null,
      logoOnDark: null,
      shareCard: null,
      stylesheet: `/brand/${version}/brand.css`,
    });

    const current = await request(version, 'brand.css');
    expect(await current.text()).toBe(':root{}');
    expect(current.headers.get('content-type')).toContain('text/css');
    expect(current.headers.get('cache-control')).toContain('immutable');
    const other = await request('older', 'brand.css');
    expect(other.headers.get('cache-control')).toBe('no-store');
    for (const name of ['notes.txt', '../brand.css', 'constructor']) {
      const missing = await request(version, name);
      expect(missing.status).toBe(404);
      expect(missing.headers.get('cache-control')).toBe('no-store');
    }
  });

  it('changes the version when a file changes', () => {
    writeFileSync(join(directory, 'brand.css'), 'a');
    const before = readBrandFiles(directory)?.version;
    writeFileSync(join(directory, 'brand.css'), 'b');
    expect(readBrandFiles(directory)?.version).not.toBe(before);
  });

  it('falls back to the built-in look when the folder is unreadable', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubEnv('IOLAUS_BRAND_DIR', join(directory, 'missing'));
    expect(getBrand()).toBeNull();
    expect(log).toHaveBeenCalledOnce();
  });
});
