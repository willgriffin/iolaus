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

/**
 * The outcomes recorded for an application, newest first, from its audit
 * records (#465). The audit for an outcome is written before the status is;
 * when that write then loses to another change, a "blocked" audit follows.
 * Such an attempt was never recorded, so it is left out.
 */
export function recordedApplicationOutcomes(
  audits: readonly Record<string, unknown>[],
): RecordedApplicationOutcome[] {
  const ordered = audits
    .map((audit, index) => ({ at: time(audit), audit, index }))
    .sort((a, b) => a.at - b.at || a.index - b.index);
  const kept: {
    input: Record<string, unknown>;
    audit: Record<string, unknown>;
  }[] = [];
  for (const { audit } of ordered) {
    const input = parsed(audit.inputJson);
    const runType = text(audit.runType);
    if (runType === BLOCKED) {
      // Withdraw the attempt this refusal belongs to: the latest one for the
      // same move.
      for (let index = kept.length - 1; index >= 0; index -= 1) {
        const candidate = kept[index].input;
        if (
          candidate.fromStatus === input.fromStatus &&
          candidate.toStatus === input.toStatus
        ) {
          kept.splice(index, 1);
          break;
        }
      }
      continue;
    }
    if (runType !== RECORDED || text(audit.status) !== 'succeeded') continue;
    if (!text(input.toStatus)) continue;
    kept.push({ audit, input });
  }
  return kept.reverse().map(({ audit, input }) => {
    const output = parsed(audit.outputJson);
    const status = text(input.toStatus);
    const occurredOn = text(output.occurredOn);
    return {
      label:
        applicationStatusDefinitions.find(
          (definition) => definition.value === status,
        )?.label ?? status,
      note: text(output.note),
      occurredOn: DAY.test(occurredOn) ? occurredOn : '',
      status,
    };
  });
}

/** Read an application's recorded outcomes, scoped to its owner. */
export async function loadRecordedApplicationOutcomes(
  applicationId: string,
  subject: WorkspaceSubject,
): Promise<RecordedApplicationOutcome[]> {
  if (!applicationId) return [];
  const verifiedSubject = requireWorkspaceSubject(subject);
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
  return recordedApplicationOutcomes(audits);
}
