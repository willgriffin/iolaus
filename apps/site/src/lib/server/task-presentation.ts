import {
  type AdminRecord,
  listAdminRecords,
  requireAdminResource,
} from './admin-data';
import { listPrivateRecords } from './private-workspace';
import {
  type CandidateWorkspaceSubject,
  requireCandidateWorkspaceSubject,
  type WorkspaceSubject,
} from './workspace-subject';

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

/**
 * Names the job behind a task title that ends in a record id. Workflow tasks
 * are stored as "Check application status: <application id>"; the id means
 * nothing to a reader, so it is replaced by "Job title · Employer" when the
 * task is shown. The stored title is never changed.
 */
export function taskTitleWithContext(
  title: string,
  recordId: string,
  context: string,
): string {
  if (!recordId || !title.endsWith(recordId)) return title;
  const lead = title.slice(0, -recordId.length);
  return context ? `${lead}${context}` : lead.replace(/[:\s]+$/, '');
}

/**
 * Resolves, for the tasks about to be shown, the title of each task that
 * belongs to one of the owner's applications, by task id. Three batched
 * reads, the first owner-scoped; nothing is written.
 */
export async function presentTaskTitles(
  tasks: readonly Record<string, unknown>[],
  subject: CandidateWorkspaceSubject,
): Promise<Map<string, string>> {
  const titles = new Map<string, string>();
  const applicationIds = unique(tasks.map((task) => text(task.applicationId)));
  if (!applicationIds.length) return titles;

  const applications = (await listPrivateRecords('Application', subject, {
    where: { 'id in': applicationIds },
    limit: applicationIds.length,
  })) as Record<string, unknown>[];
  const applicationById = new Map(
    applications.map((application) => [text(application.id), application]),
  );
  const opportunityIds = unique(
    applications.map((application) => text(application.opportunityId)),
  );
  const postings: AdminRecord[] = opportunityIds.length
    ? await listAdminRecords(requireAdminResource('opportunities'), {
        where: { 'id in': opportunityIds },
        limit: opportunityIds.length,
        select: ['id', 'title', 'companyId'],
      })
    : [];
  const postingById = new Map(
    postings.map((posting) => [text(posting.id), posting]),
  );
  const companyIds = unique(postings.map((posting) => text(posting.companyId)));
  const companies: AdminRecord[] = companyIds.length
    ? await listAdminRecords(requireAdminResource('companies'), {
        where: { 'id in': companyIds },
        limit: companyIds.length,
        select: ['id', 'name'],
      })
    : [];
  const companyNameById = new Map(
    companies.map((company) => [text(company.id), text(company.name)]),
  );

  for (const task of tasks) {
    const taskId = text(task.id);
    const applicationId = text(task.applicationId);
    const application = applicationById.get(applicationId);
    if (!taskId || !application) continue;
    const posting = postingById.get(text(application.opportunityId));
    const jobTitle = text(posting?.title);
    const employer = companyNameById.get(text(posting?.companyId)) ?? '';
    const context = jobTitle
      ? `${jobTitle}${employer ? ` · ${employer}` : ''}`
      : employer;
    titles.set(
      taskId,
      taskTitleWithContext(text(task.title), applicationId, context),
    );
  }
  return titles;
}

/**
 * Adds `displayTitle` to serialized task records for a list or record page.
 * No stored field is replaced, so a record that later feeds a form still
 * holds what is stored.
 */
export async function withTaskTitles(
  records: AdminRecord[],
  subject: WorkspaceSubject | null | undefined,
): Promise<AdminRecord[]> {
  if (!subject?.profileId || !records.length) return records;
  const titles = await presentTaskTitles(
    records,
    requireCandidateWorkspaceSubject(subject),
  );
  if (!titles.size) return records;
  return records.map((record) => {
    const displayTitle = titles.get(text(record.id));
    return displayTitle ? { ...record, displayTitle } : record;
  });
}
