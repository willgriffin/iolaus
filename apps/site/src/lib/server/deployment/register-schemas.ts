import { createRequire } from 'node:module';
import {
  loadExternalManifestSync,
  loadManifestFromPathSync,
  ObjectRegistry,
} from '@happyvertical/smrt-core';

/** Packages whose tables are part of the build although no model is imported.
 *
 * Chat exposes an authorized facade, not its private model constructors, and
 * importing that facade also evaluates unrelated message APIs and classes. The
 * MCP package's call-audit model sits behind an entry point this app does not
 * use. The migration must still plan both: a production build refuses a
 * database whose migration did not cover every table in the build.
 */
const METADATA_ONLY_PACKAGES = [
  '@happyvertical/smrt-chat',
  '@happyvertical/smrt-app-mcp',
] as const;

/** A released package manifest, found from this module rather than the cwd.
 *
 * `loadExternalManifestSync` resolves packages from `process.cwd()`. The
 * deployed image runs every entrypoint from the repository root (`cd /app`),
 * where these packages are not installed: they are dependencies of
 * `apps/site` only. Resolving from this module's own location works from any
 * working directory, so migrations and startup do not depend on the caller's
 * cwd. Returns null only when the package genuinely ships no manifest.
 */
function loadReleasedManifest(packageName: string) {
  const cached = loadExternalManifestSync(packageName, { warn: false });
  if (cached) return cached;
  let manifestPath: string;
  try {
    manifestPath = createRequire(import.meta.url).resolve(
      `${packageName}/manifest.json`,
    );
  } catch {
    return null;
  }
  return loadManifestFromPathSync(manifestPath);
}

/** Register schema metadata through the registry's public metadata-only API. */
export function registerDeploymentSchemaMetadata(): void {
  for (const packageName of METADATA_ONLY_PACKAGES) {
    const manifest = loadReleasedManifest(packageName);
    if (!manifest)
      throw new Error(`Released schema manifest is missing: ${packageName}.`);
    for (const [name, definition] of Object.entries(manifest.objects)) {
      if (
        definition.packageName !== packageName ||
        !definition.schema ||
        ObjectRegistry.getClassByQualifiedName(name)
      )
        continue;
      ObjectRegistry.registerFromManifest(name, definition, packageName);
    }
  }
}

registerDeploymentSchemaMetadata();
