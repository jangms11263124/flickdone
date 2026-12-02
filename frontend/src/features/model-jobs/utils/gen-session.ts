import { isApiError } from '@/lib/api';
import type { ModelInterpretation } from '../api/contract';
import { fetchModelJob, type ModelJob } from '../api/model-jobs-api';
import { hasResult, type ModelVersion } from './model-versions';

/** 작업 하나와 그 작업을 만든 글 · 해석 */
type JobEntry = {
  jobId: string;
  text?: string;
  /** text를 보낸 차례대로 나눈 글. 읽을 때 sentTexts가 text와 맞는지 본다 */
  parts?: readonly string[];
  interpretation?: ModelInterpretation;
};

/**
 * 견적을 만들기 전 첫 화면(/quote/new)의 말로 만들기를 적는 자리. 견적은 '제작 조건 고르기'로 넘어갈 때 만든다 (4차 QA 4번)
 */
export const NEW_QUOTE_SCOPE = 'new';

/**
 * 첫 화면의 말로 만들기를 이 탭에 적어 둔 것. 작업에 견적 번호가 없어(docs/screens.md 4장 '작업과 견적 잇기')
 * 새로고침해도 다 만든 모양과 따라가던 작업을 되찾는 데 쓴다 (S15P31D110-236, 4차 QA 4번)
 */
export type GenRecord = {
  /** 다 만든 모양들 (처음 모양 · 수정 N). base는 고친 바탕 모양의 순서 */
  versions: (JobEntry & { base: number | null })[];
  /** 따라가던 작업 (다 만들기 전 · 실패). 다 만들면 versions로 옮겨 적는다 */
  job?: JobEntry & { base?: number };
  /** 모델 칸에서 고른 모양 */
  selected: number;
};

/** 되찾은 말로 만들기 (useTextToModel의 restore) */
export type GenRestore = {
  versions: readonly ModelVersion[];
  selected: number;
  job?: {
    job: ModelJob;
    text?: string;
    parts?: readonly string[];
    interpretation?: ModelInterpretation;
    base?: number;
  };
  /**
   * 잠깐 못 읽은 작업(연결 끊김 등)이 있다. 없어진 작업(404 · 410)이나 권한 오류와 달리 다음에 다시 읽을 수 있어,
   * 고객이 무언가 바꾸기 전까지는 적어 둔 것을 지우지 않는다(useStartGen)
   */
  incomplete?: boolean;
};

/** 다시 읽어도 소용없는 실패: 없어졌거나(404 · 410) 남의 것 · 로그인 문제 */
const gone = (error: unknown) =>
  isApiError(error) && [401, 403, 404, 410].includes(error.status);

const storageKey = (scope: string) => `flickdone:model-jobs:${scope}`;

const isEntry = (value: unknown): value is JobEntry =>
  typeof value === 'object' &&
  value !== null &&
  'jobId' in value &&
  typeof value.jobId === 'string';

/** 저장소를 못 쓰거나(사생활 보호 모드 등) 모르는 형식이면 없는 것으로 본다 */
export function readGenRecord(scope: string): GenRecord | null {
  try {
    const raw = globalThis.sessionStorage.getItem(storageKey(scope));
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<GenRecord> | null;
    if (
      !value ||
      !Array.isArray(value.versions) ||
      !value.versions.every(isEntry) ||
      (value.job !== undefined && !isEntry(value.job))
    ) {
      return null;
    }
    return {
      versions: value.versions,
      job: value.job,
      selected: typeof value.selected === 'number' ? value.selected : 0,
    };
  } catch {
    return null;
  }
}

/** 적거나(record) 지운다(null). 저장소를 못 쓰면 이 탭에서만 잃는다 */
export function writeGenRecord(scope: string, record: GenRecord | null) {
  try {
    if (record) {
      globalThis.sessionStorage.setItem(
        storageKey(scope),
        JSON.stringify(record),
      );
    } else globalThis.sessionStorage.removeItem(storageKey(scope));
  } catch {
    // 적지 못해도 화면은 그대로 쓴다
  }
}

const reloadKey = `flickdone:model-jobs:${NEW_QUOTE_SCOPE}:reload`;
const reloadUsedKey = `${reloadKey}:used`;

/** 새로고침으로 본다: 첫 화면을 떠난 뒤 이 시간 안에 다시 열었다 */
const RELOAD_WINDOW_MS = 15_000;
/** 한 번 쓴 새로고침 표시를 같은 결과로 다시 읽는 시간. 개발 모드가 화면을 한 번 더 그리는 사이(StrictMode · FreshOnReturn) */
const REMOUNT_WINDOW_MS = 2_000;

/**
 * 첫 화면을 떠나는 시각(새로고침 · 탭 닫기 · 다른 사이트로 감). 바로 다시 열면(새로고침) 적어 둔 말로 만들기를 되살리고,
 * 앱 안에서 다른 화면에 갔다가 돌아오면(표시 없음 · 이미 씀) 처음부터 시작한다 (FreshOnReturn과 같은 결과, 4차 QA 4번).
 * 떠날 때마다 쓴 기록을 지워 다음에 다시 열 때 새로 정한다
 */
export function markStartReload(now: number = Date.now()) {
  try {
    globalThis.sessionStorage.setItem(reloadKey, String(now));
    globalThis.sessionStorage.removeItem(reloadUsedKey);
  } catch {
    // 적지 못하면 새로고침 뒤 처음부터 시작한다
  }
}

/**
 * 새로고침으로 다시 열었는지. 표시는 한 번만 쓴다: 처음 읽은 뒤 잠깐(개발 모드 다시 그리기)만 같게 답하고,
 * 그 뒤 앱 안에서 다른 화면에 갔다 돌아오면 15초 안이어도 처음부터 시작한다 (4차 QA 4번 리뷰)
 */
export function readStartReload(now: number = Date.now()): boolean {
  try {
    const storage = globalThis.sessionStorage;
    const at = Number(storage.getItem(reloadKey));
    if (!(at > 0 && now - at >= 0 && now - at < RELOAD_WINDOW_MS)) return false;
    const used = Number(storage.getItem(reloadUsedKey));
    if (used > 0) return now - used >= 0 && now - used < REMOUNT_WINDOW_MS;
    storage.setItem(reloadUsedKey, String(now));
    return true;
  } catch {
    return false;
  }
}

/** 지금 말로 만들기를 적을 모양. 다 만든 모양도 따라가는 작업도 없으면 null(지운다) */
export function genRecord(
  versions: readonly ModelVersion[],
  selected: number,
  job?: GenRecord['job'],
): GenRecord | null {
  if (versions.length === 0 && !job) return null;
  return {
    versions: versions.map((version) => ({
      jobId: version.job.jobId,
      text: version.text,
      parts: version.parts,
      interpretation: version.interpretation,
      base: version.base,
    })),
    // 이미 모양 목록에 들어간 작업은 다시 적지 않는다
    job:
      job && !versions.some((v) => v.job.jobId === job.jobId) ? job : undefined,
    selected,
  };
}

/**
 * 적어 둔 작업을 다시 읽어 모양 목록과 따라가던 작업을 되살린다. 못 읽은 작업(없어짐 · 결과 없음)은 빼고,
 * 뺀 모양을 바탕으로 둔 수정은 바탕 없이 둔다
 */
export async function restoreGen(
  record: GenRecord,
  fetchJob: (jobId: string) => Promise<ModelJob> = fetchModelJob,
): Promise<GenRestore> {
  const ids = [
    ...record.versions.map((v) => v.jobId),
    ...(record.job ? [record.job.jobId] : []),
  ];
  const settled = await Promise.allSettled(ids.map((id) => fetchJob(id)));
  const jobs = new Map<string, ModelJob>();
  let incomplete = false;
  settled.forEach((outcome, i) => {
    const id = ids[i];
    if (outcome.status === 'fulfilled' && id) jobs.set(id, outcome.value);
    else if (outcome.status === 'rejected' && !gone(outcome.reason)) {
      incomplete = true;
    }
  });

  const moved = new Map<number, number>();
  const versions: ModelVersion[] = [];
  record.versions.forEach((entry, index) => {
    const job = jobs.get(entry.jobId);
    if (!job || !hasResult(job)) return;
    moved.set(index, versions.length);
    versions.push({
      job,
      text: entry.text,
      parts: entry.parts,
      interpretation: entry.interpretation,
      base: entry.base === null ? null : (moved.get(entry.base) ?? null),
    });
  });

  const current = record.job ? jobs.get(record.job.jobId) : undefined;
  const last = Math.max(versions.length - 1, 0);
  return {
    ...(incomplete ? { incomplete } : {}),
    versions,
    selected: Math.min(moved.get(record.selected) ?? last, last),
    job:
      current && record.job
        ? {
            job: current,
            text: record.job.text,
            parts: record.job.parts,
            interpretation: record.job.interpretation,
            base:
              record.job.base === undefined
                ? undefined
                : moved.get(record.job.base),
          }
        : undefined,
  };
}
