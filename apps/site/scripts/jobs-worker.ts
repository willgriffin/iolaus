import './jobs-worker-bootstrap.js';
import { releaseDeploymentProtocolEnabled } from '../../../scripts/smrt-deployment-schema.mjs';
import { resolveDatabase } from '@happyvertical/smrt-core';
import { ScheduleRunner, TaskRunner, type SmrtJob } from '@happyvertical/smrt-jobs';
import { getDbConfig } from '../src/lib/server/db.js';
import { startMatchingCandidateInterpretationWorker } from '../src/lib/server/matching-candidate-worker.js';
import { startMatchingSourceExtractionWorker } from '../src/lib/server/matching-source-extraction-worker.js';
import { startMatchingWorker } from '../src/lib/server/matching-projection-worker.js';
import { assertDeployedSchemaReady } from '../src/lib/server/deployment/schema.js';
import { ensureSourceScheduleTable, SCHEDULED_SOURCE_QUEUE, SOURCE_CRAWL_QUEUE } from '../src/lib/server/source-schedules.js';
import {
  createSourceCrawlWatchdogRunner,
  reconcileFailedSourceCrawlJob,
} from '../src/lib/server/source-crawl-watchdog.js';
import { repairQueuedResumeImports } from '../src/lib/server/resume-import-runtime.js';
import {
  TASK_WORKER_SHUTDOWN_TIMEOUT_MS,
  taskWorkerQueues,
} from './jobs-worker-config.js';
import { drainJobWorkerRunners } from './jobs-worker-lifecycle.js';
import { startTaskWorker } from './jobs-worker-runtime.js';
import { startWorkerHeartbeat } from '../../../scripts/smrt-worker-heartbeat.mjs';

process.env.TZ ||= 'UTC';

function numberFromEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function scheduleIdForJob(job: SmrtJob): string {
  const scheduleId = job.args?._scheduleId;
  return typeof scheduleId === 'string' ? scheduleId : '';
}

const taskHeartbeatInterval = numberFromEnv('SMRT_JOBS_WORKER_HEARTBEAT_MS', 30_000);
const staleJobThresholdMs = numberFromEnv('SMRT_JOBS_WORKER_STALE_MS', 10 * 60_000);
const sourceCrawlWatchdogIntervalMs = numberFromEnv(
  'SOURCE_CRAWL_WATCHDOG_MS',
  60_000,
);
const resumeImportRepairIntervalMs = numberFromEnv(
  'RESUME_IMPORT_REPAIR_MS',
  5 * 60_000,
);
const releaseProtocol = releaseDeploymentProtocolEnabled();
const db = await resolveDatabase(getDbConfig());
if (releaseProtocol && getDbConfig().type === 'postgres') await assertDeployedSchemaReady(db);
else await ensureSourceScheduleTable(db);
// Stale-crawl recovery is bounded and runs after the heartbeat starts, so a
// large backlog can never keep the worker from becoming ready.
const sourceCrawlWatchdogRunner = createSourceCrawlWatchdogRunner(db);
void repairQueuedResumeImports(db).catch(() => {
  console.error('Resume import recovery failed.');
});

const taskRunner = new TaskRunner({
  concurrency: numberFromEnv('SMRT_JOBS_WORKER_CONCURRENCY', 2),
  heartbeatInterval: taskHeartbeatInterval,
  pollInterval: numberFromEnv('SMRT_JOBS_WORKER_POLL_MS', 1_000),
  queues: taskWorkerQueues,
  shutdownTimeout: numberFromEnv(
    'SMRT_JOBS_WORKER_SHUTDOWN_MS',
    TASK_WORKER_SHUTDOWN_TIMEOUT_MS,
  ),
  staleJobThresholdMs,
});
const scheduleRunner = new ScheduleRunner({
  pollInterval: numberFromEnv('SMRT_JOBS_SCHEDULE_POLL_MS', 60_000),
  staleJobThresholdMs,
  taskHeartbeatInterval,
});

taskRunner.on('job:completed', (job) => {
  const scheduleId = scheduleIdForJob(job);
  if (!scheduleId) return;
  void scheduleRunner.handleJobCompletion(scheduleId, true).catch((error) => {
    console.error('Failed to mark schedule completed:', error);
  });
});

taskRunner.on('job:failed', (job, error) => {
  if (
    [SOURCE_CRAWL_QUEUE, SCHEDULED_SOURCE_QUEUE].includes(job.queue) &&
    job.id
  ) {
    void reconcileFailedSourceCrawlJob(job.id, db).catch((reconcileError) => {
      console.error('Failed to reconcile source crawl job:', reconcileError);
    });
  }
  const scheduleId = scheduleIdForJob(job);
  if (!scheduleId) return;
  void scheduleRunner.handleJobCompletion(scheduleId, false, error.message).catch((scheduleError) => {
    console.error('Failed to mark schedule failed:', scheduleError);
  });
});

taskRunner.on('runner:error', (error) => {
  console.error('Task runner error:', error);
});
scheduleRunner.on('runner:error', (error) => {
  console.error('Schedule runner error:', error);
});

await taskRunner.initialize(db);
await scheduleRunner.initialize(db);
await startTaskWorker(taskRunner);
const stopHeartbeat = await startWorkerHeartbeat({ kind: 'task' });
void sourceCrawlWatchdogRunner.run();
const matchingDialect = getDbConfig().type === 'sqlite' ? 'sqlite' : 'postgres';
const stopMatching = startMatchingWorker(db, matchingDialect);
const stopMatchingExtraction = startMatchingSourceExtractionWorker(db, matchingDialect);
const stopCandidateInterpretation = startMatchingCandidateInterpretationWorker(db, matchingDialect);

const sourceCrawlWatchdog = setInterval(() => {
  void sourceCrawlWatchdogRunner.run();
}, sourceCrawlWatchdogIntervalMs);
const resumeImportRepair = setInterval(() => {
  void repairQueuedResumeImports(db).catch(() => {
    console.error('Resume import recovery failed.');
  });
}, resumeImportRepairIntervalMs);

console.log(
  `SMRT jobs worker started for queues ${taskWorkerQueues.join(', ')}.`,
);

let shuttingDown = false;
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}; stopping SMRT jobs worker.`);

  clearInterval(sourceCrawlWatchdog);
  clearInterval(resumeImportRepair);
  await Promise.all([
    stopMatching(),
    stopMatchingExtraction(),
    stopCandidateInterpretation(),
    drainJobWorkerRunners({ scheduleRunner, stopHeartbeat, taskRunner }),
  ]);
  process.exit(0);
}

process.once('SIGINT', (signal) => {
  void shutdown(signal);
});
process.once('SIGTERM', (signal) => {
  void shutdown(signal);
});
