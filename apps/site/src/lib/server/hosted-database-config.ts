// Hosted PostgreSQL settings with no framework or application imports, so small
// operator processes such as the deployment monitor can use them cheaply.

/**
 * Per-process PostgreSQL pool ceiling.
 *
 * `@happyvertical/sql` defaults every pool to 20 clients, but the hosted
 * runtime role is capped at 30 connections across the web replicas and both
 * workers. Bursts grew several pools toward 20 at once and failed with
 * `too many connections for role` (53300). Five per process keeps two web
 * replicas plus a rollout surge and both workers inside the role limit;
 * `IOLAUS_DB_POOL_MAX` raises it where the role limit allows.
 */
export const DEFAULT_HOSTED_DATABASE_POOL_MAX = 5;

export function hostedDatabasePoolMax(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env.IOLAUS_DB_POOL_MAX?.trim();
  if (!raw) return DEFAULT_HOSTED_DATABASE_POOL_MAX;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error('IOLAUS_DB_POOL_MAX must be a positive integer.');
  }
  return value;
}

/** Bound native pool acquisition, including pinned lifecycle sessions. */
export const DEFAULT_DATABASE_CONNECTION_TIMEOUT_MS = 5_000;
export function databaseConnectionTimeoutMillis(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env.IOLAUS_DB_CONNECTION_TIMEOUT_MS?.trim();
  if (!raw) return DEFAULT_DATABASE_CONNECTION_TIMEOUT_MS;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 2_147_483_647)
    throw new Error(
      'IOLAUS_DB_CONNECTION_TIMEOUT_MS must be a positive bounded integer.',
    );
  return value;
}

export function validateHostedDatabaseUrlFor(
  databaseUrl: string,
  appId: string,
): string {
  const url = new URL(databaseUrl);
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error('Public deployments require a PostgreSQL DATABASE_URL.');
  }
  const databaseName = decodeURIComponent(
    url.pathname.replace(/^\/+|\/+$/gu, ''),
  );
  const expectedNamespace = appId.replaceAll('-', '_');
  if (
    !databaseName ||
    ['iolaus', 'iolaus_dev', 'postgres', 'template0', 'template1'].includes(
      databaseName,
    ) ||
    (databaseName !== expectedNamespace &&
      !databaseName.startsWith(`${expectedNamespace}_`))
  ) {
    throw new Error(
      'Public deployments must use an operator-unique PostgreSQL database name.',
    );
  }
  return databaseUrl;
}
