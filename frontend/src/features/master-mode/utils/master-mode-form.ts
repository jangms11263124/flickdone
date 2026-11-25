import { isApiError } from '@/lib/api';
import {
  DEMO_DELAY_RANGE,
  MAX_DEMO_MODEL_BYTES,
  type DemoBlocker,
  type DemoSettings,
} from '../api/master-mode-api';

export type DemoForm = {
  subjectKo: string;
  delaySeconds: string;
  emails: string;
};
export type DemoFormErrors = Partial<Record<keyof DemoForm, string>>;

export const formOf = (settings: DemoSettings): DemoForm => ({
  subjectKo: settings.subjectKo ?? '',
  delaySeconds: String(settings.delaySeconds),
  emails: settings.customers.map((c) => c.email).join('\n'),
});

/** 줄 · 쉼표로 나눈 이메일 */
export function emailsOf(text: string): string[] {
  return text
    .split(/[\n,]/)
    .map((line) => line.trim().toLowerCase())
    .filter(Boolean);
}

export function validateDemoForm(form: DemoForm): DemoFormErrors {
  const errors: DemoFormErrors = {};
  const name = form.subjectKo.trim();
  if (!name) errors.subjectKo = '보일 이름을 입력해주세요.';
  else if (name.length > 40) errors.subjectKo = '40자까지 쓸 수 있어요.';
  const delay = Number(form.delaySeconds);
  if (
    !Number.isInteger(delay) ||
    delay < DEMO_DELAY_RANGE.min ||
    delay > DEMO_DELAY_RANGE.max
  )
    errors.delaySeconds = `${DEMO_DELAY_RANGE.min}~${DEMO_DELAY_RANGE.max}초 사이 정수로 입력해주세요.`;
  const emails = emailsOf(form.emails);
  if (emails.length === 0)
    errors.emails = '고객 이메일을 1개 이상 입력해주세요.';
  else if (emails.length > 20) errors.emails = '20개까지 입력할 수 있어요.';
  return errors;
}

export const BLOCKER_TEXT: Record<DemoBlocker, string> = {
  NO_MODEL: '시연 모델을 올려주세요.',
  ANALYZING: '모델을 분석하고 있어요. 끝나면 켤 수 있어요.',
  ANALYSIS_OUTDATED:
    "분석기 버전이 바뀌었거나 화면용 미리보기가 없는 옛 분석이에요. '다시 분석'을 눌러주세요.",
  ANALYSIS_FAILED:
    '모델 분석 결과를 쓸 수 없어요. 다시 분석하거나 다른 모델을 올려주세요.',
  NO_NAME: '보일 이름을 저장해주세요.',
  NO_CUSTOMERS: '시연할 고객 이메일을 저장해주세요.',
};

export function modelFileProblem(file: File): string | null {
  if (!file.name.toLowerCase().endsWith('.stl'))
    return 'mm 단위 STL 파일만 올릴 수 있어요.';
  if (file.size > MAX_DEMO_MODEL_BYTES)
    return '50MB 이하 STL만 올릴 수 있어요.';
  return null;
}

export function saveFailure(error: unknown): string {
  if (isApiError(error) && error.code === 'MASTER_MODE_NOT_READY')
    return '아직 켤 수 없어요. 아래 안내를 먼저 확인해주세요.';
  if (isApiError(error) && error.code === 'VALIDATION_FAILED') {
    const fields = (error.details.fields ?? []) as { path?: string }[];
    if (fields.some((f) => f.path?.startsWith('customerEmails')))
      return '고객 계정 이메일이 아닌 줄이 있어요.';
  }
  return '저장하지 못했어요. 다시 시도해주세요.';
}

export function uploadFailure(error: unknown): string {
  if (isApiError(error) && error.code === 'FILE_INVALID') return error.message;
  if (isApiError(error) && error.code === 'FILE_TOO_LARGE')
    return '50MB 이하 STL만 올릴 수 있어요.';
  return '모델을 올리지 못했어요. 다시 시도해주세요.';
}
