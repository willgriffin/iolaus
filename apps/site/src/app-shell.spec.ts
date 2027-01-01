import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('app shell', () => {
  it('makes no third-party font requests', () => {
    const html = readFileSync(new URL('./app.html', import.meta.url), 'utf8');
    expect(html).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com/u);
  });
});
