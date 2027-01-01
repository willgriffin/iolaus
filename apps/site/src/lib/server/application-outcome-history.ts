import { applicationStatusDefinitions } from '$lib/objects/lifecycle';
import {
  listPrivateRecords,
  requireWorkspaceSubject,
} from './private-workspace';
import type { WorkspaceSubject } from './workspace-subject';

/** One outcome recorded for an application, as the page shows it. */
export interface RecordedApplicationOutcome {
  label: string;
  note: string;
  /** The day it happened, `YYYY-MM-DD`, as the owner entered it. */
  occurredOn: string;
  status: string;
}

const RECORDED = 'application_outcome';
const BLOCKED = 'application_outcome_blocked';
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function parsed(value: unknown): Record<string, unknown> {
  try {
    const result: unknown = JSON.parse(text(value) || '{}');
    return result && typeof result === 'object' && !Array.isArray(result)
      ? (result as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function time(record: Record<string, unknown>): number {
  for (const key of ['finishedAt', 'startedAt', 'created_at']) {
    const value = record[key];
    const at =
      value instanceof Date ? value.getTime() : Date.parse(text(value));
    if (Number.isFinite(at)) return at;
  }
  return 0;
}

interface Attempt {
  at: number;
  audit: Record<string, unknown>;
  input: Record<string, unknown>;
}

/**
 * The outcomes recorded for an application, newest first, from its audit
 * records (#465).
 *
 * The audit for an outcome is written before the status is, so an audit alone
 * does not prove the outcome was recorded. Two checks decide:
 * - when the status write loses to another change, a "blocked" audit follows
 *   and names the attempt, which is left out;
 * - the list must lead to the application's current status. Walking back from
 *   it, each step keeps the latest attempt that produced that status, so an
 *   attempt whose write never happened (and left no "blocked" audit) is not
 *   shown.
 */
export function recordedApplicationOutcomes(
  audits: readonly Record<string, unknown>[],
  currentStatus: unknown,
): RecordedApplicationOutcome[] {
  const ordered = audits
    .map((audit, index) => ({ at: time(audit), audit, index }))
    .sort((a, b) => a.at - b.at || a.index - b.index);
  const attempts: Attempt[] = [];
  for (const { at, audit } of ordered) {
    const input = parsed(audit.inputJson);
    const runType = text(audit.runType);
    if (runType === BLOCKED) {
      const named = text(input.attemptAuditId);
      // Older refusals name no attempt: withdraw the latest one for the
      // same move.
      for (let index = attempts.length - 1; index >= 0; index -= 1) {
        const candidate = attempts[index];
        if (
          named
            ? text(candidate.audit.id) === named
            : candidate.input.fromStatus === input.fromStatus &&
              candidate.input.toStatus === input.toStatus
        ) {
          attempts.splice(index, 1);
          break;
        }
      }
      continue;
    }
    if (runType !== RECORDED || text(audit.status) !== 'succeeded') continue;
    if (!text(input.toStatus)) continue;
    attempts.push({ at, audit, input });
  }

  // Archiving is not an outcome and does not keep the status before it, so
  // an archived application is anchored on its latest attempt. Known limit:
  // a last attempt whose write failed without a refusal cannot be told apart
  // there.
  const status = text(currentStatus);
  let expected =
    status === 'archived' ? text(attempts.at(-1)?.input.toStatus) : status;
  const chain: Attempt[] = [];
  let before = attempts.length;
  while (expected && chain.length < applicationStatusDefinitions.length) {
    let found = -1;
    for (let index = before - 1; index >= 0; index -= 1) {
      if (attempts[index].input.toStatus === expected) {
        found = index;
        break;
      }
    }
    if (found < 0) break;
    chain.push(attempts[found]);
    expected = text(attempts[found].input.fromStatus);
    before = found;
  }

  return chain.map(({ audit, input }) => {
    const output = parsed(audit.outputJson);
    const outcome = text(input.toStatus);
    const occurredOn = text(output.occurredOn);
    return {
      label:
        applicationStatusDefinitions.find(
          (definition) => definition.value === outcome,
        )?.label ?? outcome,
      note: text(output.note),
      occurredOn: DAY.test(occurredOn) ? occurredOn : '',
      status: outcome,
    };
  });
}

/**
 * Read an application's recorded outcomes, scoped to its owner. The list is
 * extra to the page: a failed read shows no list and does not fail the page.
 */
export async function loadRecordedApplicationOutcomes(
  application: Record<string, unknown>,
  subject: WorkspaceSubject,
): Promise<RecordedApplicationOutcome[]> {
  const applicationId = text(application.id);
  if (!applicationId) return [];
  const verifiedSubject = requireWorkspaceSubject(subject);
  try {
    const audits: Record<string, unknown>[] = [];
    for (const runType of [RECORDED, BLOCKED]) {
      audits.push(
        ...((await listPrivateRecords('AgentRun', verifiedSubject, {
          limit: 50,
          orderBy: 'created_at DESC',
          where: { applicationId, runType },
        })) as Record<string, unknown>[]),
      );
    }
    return recordedApplicationOutcomes(audits, application.status);
  } catch (cause) {
    console.error(
      JSON.stringify({
        error: cause instanceof Error ? cause.name : typeof cause,
        event: 'application_outcomes.unavailable',
      }),
    );
    return [];
  }
}
