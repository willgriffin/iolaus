import { ObjectRegistry } from '@happyvertical/smrt-core';
import { describe, expect, it } from 'vitest';
import { listMcpTools } from './mcp-tools.js';
import { listOwnerToolNames } from './tool-catalog.js';

function attachmentRegistrations(): string[] {
  return [...ObjectRegistry.getAllClasses()]
    .filter(([, registered]) => registered.name === 'Attachment')
    .map(([key]) => key)
    .sort();
}

function catalog(tools: Awaited<ReturnType<typeof listMcpTools>>) {
  return tools.map((tool) => ({
    inputSchema: tool.inputSchema,
    name: tool.name,
  }));
}

// A dependency package may register a class whose simple name matches an
// application class. `@happyvertical/smrt-chat` does so lazily: it loads
// `@happyvertical/smrt-messages`, which registers its own MCP-exposed
// `Attachment`. The generated catalog must stay scoped to this application's
// classes, or the fail-closed owner allow-list cannot be derived at all.
describe('MCP tool catalog with a foreign same-named class', () => {
  it('is unchanged once a dependency registers its own Attachment', async () => {
    const before = catalog(await listMcpTools({ authenticated: true }));
    const ownerToolsBefore = await listOwnerToolNames();
    expect(attachmentRegistrations()).toEqual([
      '@willgriffin/iolaus-site:Attachment',
    ]);

    await import('@happyvertical/smrt-chat');
    expect(attachmentRegistrations()).toEqual([
      '@happyvertical/smrt-messages:Attachment',
      '@willgriffin/iolaus-site:Attachment',
    ]);

    const after = await listMcpTools({ authenticated: true });
    expect(catalog(after)).toEqual(before);
    await expect(listOwnerToolNames()).resolves.toEqual(ownerToolsBefore);

    // The surviving attachment tools describe the application class.
    const create = after.find((tool) => tool.name === 'attachment_create');
    expect(
      Object.keys(
        (create?.inputSchema as { properties?: object })?.properties ?? {},
      ),
    ).toContain('candidateProfileId');
    const anonymous = await listMcpTools({ authenticated: false });
    expect(anonymous.some((tool) => tool.name.startsWith('attachment_'))).toBe(
      false,
    );
  }, 30_000);
});
