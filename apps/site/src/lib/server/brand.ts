import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Brand } from '$lib/brand';

/**
 * A deployment's own logo, colours and fonts, read once from the folder named
 * by IOLAUS_BRAND_DIR. Unset, the app keeps its built-in look. The folder is
 * trusted deployment configuration, but only known file kinds are served.
 */
const NAMED_FILES = new Map(
  Object.entries({
    'brand.css': 'text/css; charset=utf-8',
    'favicon.svg': 'image/svg+xml',
    'logo-on-dark.svg': 'image/svg+xml',
    'logo.svg': 'image/svg+xml',
    'og-card.png': 'image/png',
  }),
);
const FONT_FILE = /^[a-z0-9][a-z0-9-]*\.woff2$/u;
const MAX_FILE_BYTES = 1024 * 1024;

export interface BrandFile {
  body: Uint8Array<ArrayBuffer>;
  contentType: string;
}

export interface BrandFiles {
  files: ReadonlyMap<string, BrandFile>;
  version: string;
}

export function readBrandFiles(directory: string): BrandFiles | null {
  const files = new Map<string, BrandFile>();
  const digest = createHash('sha256');
  for (const name of readdirSync(directory).sort()) {
    const contentType =
      NAMED_FILES.get(name) ??
      (FONT_FILE.test(name) ? 'font/woff2' : undefined);
    if (!contentType) continue;
    const path = join(directory, name);
    const stat = statSync(path);
    if (!stat.isFile()) continue;
    if (stat.size > MAX_FILE_BYTES)
      throw new Error(`Brand file ${name} is larger than 1 MiB.`);
    const body = new Uint8Array(readFileSync(path));
    files.set(name, { body, contentType });
    digest.update(`${name}\0${body.byteLength}\0`).update(body);
  }
  if (!files.size) return null;
  return { files, version: digest.digest('hex').slice(0, 16) };
}

let cached: { directory: string; brand: BrandFiles | null } | undefined;

export function getBrandFiles(
  directory = process.env.IOLAUS_BRAND_DIR?.trim() ?? '',
): BrandFiles | null {
  if (!directory) return null;
  if (cached?.directory === directory) return cached.brand;
  let brand: BrandFiles | null = null;
  try {
    brand = readBrandFiles(directory);
    if (!brand) console.warn('[brand] IOLAUS_BRAND_DIR has no brand files.');
  } catch (error) {
    // A bad brand folder must not take the site down with it.
    console.error(
      '[brand] Using the built-in look; IOLAUS_BRAND_DIR could not be read:',
      error instanceof Error ? error.message : 'unknown error',
    );
  }
  cached = { directory, brand };
  return brand;
}

export function getBrand(brand = getBrandFiles()): Brand | null {
  if (!brand) return null;
  const href = (name: string) =>
    brand.files.has(name) ? `/brand/${brand.version}/${name}` : null;
  return {
    favicon: href('favicon.svg'),
    logo: href('logo.svg'),
    logoOnDark: href('logo-on-dark.svg'),
    shareCard: href('og-card.png'),
    stylesheet: href('brand.css'),
  };
}
