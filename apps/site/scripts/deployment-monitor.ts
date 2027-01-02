// Runs every five minutes in a small container. Importing the application here
// loads the whole framework and has exhausted the container's memory, so the
// hosted path uses only the database driver and dependency-free modules.
import { getDatabase } from '@happyvertical/sql';
import { projectDeploymentMonitor } from '../src/lib/server/deployment-monitor.js';
import {
  jobMonitorQuery,
  sourceCrawlMonitorParameters,
  sourceCrawlMonitorQuery,
} from '../src/lib/server/deployment-monitor-query.js';
import {
  databaseConnectionTimeoutMillis,
  hostedDatabasePoolMax,
  validateHostedDatabaseUrlFor,
} from '../src/lib/server/hosted-database-config.js';
import {
  AUTO_SUBMIT_APPLICATION_QUEUE,
  OPPORTUNITY_INTELLIGENCE_QUEUE,
  SCHEDULED_SOURCE_QUEUE,
  SOURCE_CRAWL_QUEUE,
  SOURCE_CRAWL_TIMEOUT_MS,
} from '../src/lib/server/job-queues.js';

async function monitorDatabaseConfig() {
  const profile = process.env.SMRT_RUNTIME_PROFILE;
  if (profile !== 'self-hosted' && profile !== 'cloud') {
    const { getDbConfig } = await import('../src/lib/server/db.js');
    return getDbConfig();
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error(`${profile} requires DATABASE_URL.`);
  return {
    connectionTimeoutMillis: databaseConnectionTimeoutMillis(),
    max: hostedDatabasePoolMax(),
    type: 'postgres' as const,
    url: validateHostedDatabaseUrlFor(
      url,
      process.env.SMRT_APP_ID || 'iolaus',
    ),
  };
}

const queues = [
  AUTO_SUBMIT_APPLICATION_QUEUE,
  OPPORTUNITY_INTELLIGENCE_QUEUE,
  SCHEDULED_SOURCE_QUEUE,
  SOURCE_CRAWL_QUEUE,
];
const placeholders = queues.map(() => '?').join(', ');
const database = await getDatabase(await monitorDatabaseConfig());
// This is deliberately aggregate-only: the monitor database role is permitted
// to observe queue health, never crawl identifiers, URLs, errors, or payloads.
const [sourceCrawls, jobs] = await Promise.all([
  database.query(
    sourceCrawlMonitorQuery,
    sourceCrawlMonitorParameters(new Date(), SOURCE_CRAWL_TIMEOUT_MS),
  ),
  database.query(
    jobMonitorQuery(placeholders),
    queues,
  ),
]);

const report = projectDeploymentMonitor({
  jobs: (jobs.rows ?? []).map((row) => ({
    count: Number(row.count) || 0,
    queue: String(row.queue ?? ''),
    status: String(row.status ?? ''),
  })),
  sourceCrawls: {
    active: Number(sourceCrawls.rows?.[0]?.active) || 0,
    queued: Number(sourceCrawls.rows?.[0]?.queued) || 0,
    staleRunning: Number(sourceCrawls.rows?.[0]?.stale_running) || 0,
    timedOut: Number(sourceCrawls.rows?.[0]?.timed_out) || 0,
    timedOutRecent: Number(sourceCrawls.rows?.[0]?.timed_out_recent) || 0,
  },
});
console.log(JSON.stringify(report));
if (report.status !== 'ready') process.exitCode = 1;
