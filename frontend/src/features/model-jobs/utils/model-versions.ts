import type { ModelInterpretation } from '../api/contract';
import type { ModelJob, ModelJobResult } from '../api/model-jobs-api';
import { elapsedSeconds } from './job-progress';
import { keyringKindOf, type KeyringKind } from './plan-draft';

/**
 * 다 만든 모양 하나 (와이어프레임 GenResult "처음 모양" · "수정 1"). 화면에 있는 동안만 들고 있다.
 * 0번이 처음 모양이고, 말로 고칠 때마다 수정 1 · 수정 2가 뒤에 붙는다
 */
export type ModelVersion = {
  /** 다 만든 작업 (SUCCEEDED) */
  job: ModelJob & { result: ModelJobResult };
  /** 이 모양을 만든 글. 처음 모양이면 처음 글, 수정이면 고친 글. 되찾은 작업이면 없다 */
  text?: string;
  /** text를 보낸 차례대로 나눈 글 (말풍선, sentTexts) */
  parts?: readonly string[];
  interpretation?: ModelInterpretation;
  /** 고친 바탕 모양의 순서. 처음 모양이면 null */
  base: number | null;
};

export function hasResult(
  job: ModelJob,
): job is ModelJob & { result: ModelJobResult } {
  return job.status === 'SUCCEEDED' && job.result !== null;
}

/** 같은 작업은 한 번만 붙인다 (변경 신호로 같은 결과를 여러 번 받아도). 이미 있으면 그대로 돌려준다 */
export function addVersion(
  versions: readonly ModelVersion[],
  version: ModelVersion,
): readonly ModelVersion[] {
  if (versions.some((v) => v.job.jobId === version.job.jobId)) {
    return versions;
  }
  return [...versions, version];
}

/** 숫자 끝소리로 고르는 조사. 2 · 4 · 5 · 9로 끝나면 받침이 없다(이 · 사 · 오 · 구) */
const NO_FINAL = new Set(['2', '4', '5', '9']);
// 받침이 ㄹ이거나 없으면 '로'(일 · 칠 · 팔 + 받침 없는 수)
const ROUND_FINAL = new Set(['1', '7', '8', ...NO_FINAL]);

/**
 * 낱말 끝소리에 맞춘 을/를 ("아기 고양이 키링을" · "체스 말을" · "bracket_v3를").
 * 한글은 받침, 숫자는 읽는 소리, 영어 · 기호는 모음으로 끝나는지로 고른다
 */
export function withObject(word: string): string {
  const trimmed = word.trim();
  if (!trimmed) return '';
  const last = trimmed.slice(-1);
  const code = last.codePointAt(0) ?? 0;
  let final: boolean;
  if (code >= 0xac00 && code <= 0xd7a3) final = (code - 0xac00) % 28 !== 0;
  else if (/\d/.test(last)) final = !NO_FINAL.has(last);
  else final = !/[aeiouy]/i.test(last);
  return `${trimmed}${final ? '을' : '를'}`;
}

export function versionName(index: number): string {
  return index === 0 ? '처음 모양' : `수정 ${index}`;
}

/** 올린 파일 고치기의 모양 이름: 0번은 원본, 그 뒤는 수정 1 · 수정 2 (와이어프레임 EditUploaded '원본 · 수정 1') */
export function uploadedVersionName(index: number): string {
  return index === 0 ? '원본' : `수정 ${index}`;
}

/** "처음 모양을" · "수정 1을" · "수정 2를" */
export function versionObject(index: number): string {
  if (index === 0) return '처음 모양을';
  return `수정 ${index}${NO_FINAL.has(String(index).slice(-1)) ? '를' : '을'}`;
}

/** "처음 모양으로" · "수정 1로" · "수정 3으로" */
export function versionDirection(index: number): string {
  if (index === 0) return '처음 모양으로';
  return `수정 ${index}${ROUND_FINAL.has(String(index).slice(-1)) ? '로' : '으로'}`;
}

/** 결과 카드 제목 (와이어프레임 GenResult "처음 모양을 만들었어요" · "수정 1을 만들었어요") */
export function versionTitle(index: number): string {
  return `${versionObject(index)} 만들었어요`;
}

/**
 * 이력 고르기에 둘 모양: 처음 모양과 가장 최근 수정 둘만 (2026-11-04 민석). 중간 수정(수정 1 · 수정 2 …)은
 * AI 대화의 결과 카드에 기록으로만 남는다. 모양이 하나면 고를 것이 없어 빈 목록
 */
export function pickableVersions(count: number): number[] {
  return count > 1 ? [0, count - 1] : [];
}

/** 만드는 데 걸린 초 (와이어프레임 "2분 08초"). 시작 시각부터 끝난 시각까지, 끝난 시각이 없으면 null */
export function makingSeconds(
  job: Pick<ModelJob, 'createdAt' | 'startedAt' | 'finishedAt'>,
): number | null {
  if (!job.finishedAt) return null;
  const end = Date.parse(job.finishedAt);
  if (Number.isNaN(end)) return null;
  return elapsedSeconds(job, end);
}

/**
 * 모양에 든 키링 종류(예전 고리 LOOP · 키링 구멍 HOLE). 없으면 null.
 * 고친 모양은 바탕 모양의 키링을 그대로 가지므로 바탕까지 거슬러 본다.
 * 예시 칩을 키링 칩 없음(고리 · 구멍) · '키링 구멍 뚫기'(없음)로 나눈다
 */
export function keyringKind(
  versions: readonly ModelVersion[],
  index: number,
): KeyringKind | null {
  const seen = new Set<number>();
  let at: number | null = index;
  while (at !== null && !seen.has(at)) {
    seen.add(at);
    const version: ModelVersion | undefined = versions[at];
    if (!version) return null;
    const kind = keyringKindOf(version.job.plan.operations);
    if (kind) return kind;
    at = version.base;
  }
  return null;
}

/** 키링(고리 · 구멍)이 든 모양인지 */
export function hasKeyring(
  versions: readonly ModelVersion[],
  index: number,
): boolean {
  return keyringKind(versions, index) !== null;
}
