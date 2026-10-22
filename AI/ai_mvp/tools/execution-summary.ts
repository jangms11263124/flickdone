import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function plannedCaseIds(
  manifest: Record<string, unknown>,
  datasetIds: string[],
): string[] {
  const ids = manifest.caseIds;
  if (
    ids !== undefined &&
    (!Array.isArray(ids) || ids.some((id: unknown) => typeof id !== 'string'))
  )
    throw new Error('Manifest caseIds must contain case IDs');
  const plannedIds = (ids as string[] | undefined) ?? datasetIds;
  if (
    !plannedIds.length ||
    new Set(plannedIds).size !== plannedIds.length ||
    plannedIds.some((id) => !datasetIds.includes(id))
  )
    throw new Error('Manifest has invalid or duplicate planned case IDs');
  if (
    manifest.expectedCases !== undefined &&
    manifest.expectedCases !== plannedIds.length
  )
    throw new Error('Manifest expectedCases and caseIds do not agree');
  return plannedIds;
}

function completionStatus(
  sourceChanged: boolean,
  complete: boolean,
  status: string | null,
): string {
  if (sourceChanged) return 'INVALID_SOURCE_CHANGED';
  if (complete) return 'COMPLETED';
  if (status === 'RUNNING') return 'RUNNING';
  return 'INCOMPLETE';
}

export function executionSummary(
  directory: string,
  datasetIds: string[],
  executedIds: string[],
) {
  const path = resolve(directory, 'manifest.json');
  const manifest: Record<string, unknown> = existsSync(path)
    ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>)
    : {};
  const plannedIds = plannedCaseIds(manifest, datasetIds);
  if (executedIds.some((id) => !plannedIds.includes(id)))
    throw new Error('Response case ID is outside the evaluation plan');
  const missing = plannedIds.filter((id) => !executedIds.includes(id));
  const status = typeof manifest.status === 'string' ? manifest.status : null;
  const sourceChanged =
    manifest.sourcesUnchanged === false || status === 'INVALID_SOURCE_CHANGED';
  const complete =
    !sourceChanged &&
    missing.length === 0 &&
    (status === null || status === 'COMPLETED');
  return {
    planned_cases: plannedIds.length,
    executed_cases: executedIds.length,
    not_executed_cases: missing.length,
    planned_case_ids: plannedIds,
    not_executed_case_ids: missing,
    completion_status: completionStatus(sourceChanged, complete, status),
    manifest_status: status,
    stop_reason:
      typeof manifest.stopReason === 'string' ? manifest.stopReason : null,
    evaluation_scope:
      plannedIds.length === datasetIds.length
        ? 'FULL_DATASET'
        : 'SELECTED_CASES',
    full_dataset_cases: datasetIds.length,
    plan_source: manifest.caseIds === undefined ? 'DATASET' : 'MANIFEST',
  };
}
