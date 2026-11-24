import { z } from 'zod';
import { generativeSchema } from './model-jobs.schema';

/** 원본 작업 사슬에서 읽는 최대 작업 수(처음 원본 작업 포함). 넘으면 대상 없이 둔다 */
export const SOURCE_SUBJECT_MAX_JOBS = 8;
/** 해석 입력에 싣는 대상 설명의 최대 글자 수 */
export const SOURCE_SUBJECT_MAX_LENGTH = 300;

export type SubjectChainJob = { plan: unknown; sourceJobId: string | null };

const storedPlanSchema = z.object({ generative: generativeSchema.nullable() });

/**
 * 말로 만든 결과를 다시 고칠 때 원본이 무엇인지 찾는다(11/11 QA: "귀를 크게"가 되묻기만 함).
 * 원본 작업부터 sourceJobId로 처음 생성(GENERATE)까지 거슬러 올라가 그 생성의 subject를, 없으면 생성 문장(promptEn)을 쓴다.
 * 형태 편집의 subject·promptEn은 쓰지 않는다. 대상 없이 해석한 형태 편집은 subject에 바꾼 부위
 * ("tail raised", "small crown on head")를 적기도 하고, 이를 대상으로 넘기면 해석이 엉뚱해진다(11/11 실측).
 * 올린 파일에서 시작한 사슬, 상한을 넘는 사슬, 읽을 수 없는 원본·계획은 대상 없이(undefined) 둔다
 */
export async function findSourceSubject(
  first: SubjectChainJob,
  load: (jobId: string) => Promise<SubjectChainJob | undefined>,
): Promise<string | undefined> {
  let job: SubjectChainJob | undefined = first;
  let read = 1;
  while (job) {
    const parsed = storedPlanSchema.safeParse(job.plan);
    if (!parsed.success) return undefined;
    const generative = parsed.data.generative;
    if (generative?.mode === 'GENERATE')
      return clip(generative.subject?.trim() || generative.promptEn);
    if (!job.sourceJobId || read >= SOURCE_SUBJECT_MAX_JOBS) return undefined;
    job = await load(job.sourceJobId);
    read += 1;
  }
  return undefined;
}

function clip(text: string) {
  return text.slice(0, SOURCE_SUBJECT_MAX_LENGTH).trim() || undefined;
}
