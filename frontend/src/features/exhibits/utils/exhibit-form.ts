import { isApiError } from '@/lib/api';
import {
  AUDIO_CONTENT_TYPE,
  MAX_AUDIO_BYTES,
  type AdminExhibit,
  type ExhibitCreate,
} from '../api/exhibits-api';
import { parseTypedNumber } from './exhibit-number';

export const TITLE_MAX = 200;
export const DESCRIPTION_MAX = 5000;

export type ExhibitForm = {
  number: string;
  title: string;
  description: string;
};
export type ExhibitFormErrors = Partial<Record<keyof ExhibitForm, string>>;

export const EMPTY_FORM: ExhibitForm = {
  number: '',
  title: '',
  description: '',
};

export const formOf = (exhibit: AdminExhibit): ExhibitForm => ({
  number: String(exhibit.number),
  title: exhibit.title,
  description: exhibit.description,
});

/** 서버 검증(docs/api.md 15장)과 같은 기준. 통과하면 보낼 본문 */
export function validateExhibit(
  form: ExhibitForm,
): { body: ExhibitCreate } | { errors: ExhibitFormErrors } {
  const number = parseTypedNumber(form.number);
  const title = form.title.trim();
  const description = form.description.trim();
  const errors: ExhibitFormErrors = {};
  if (number === null) errors.number = '1부터 9999까지 숫자를 입력해주세요.';
  if (!title) errors.title = '제목을 입력해주세요.';
  if (!description) errors.description = '설명을 입력해주세요.';
  if (number === null || !title || !description) return { errors };
  return { body: { number, title, description } };
}

/** 바뀐 칸만 보낸다. 바뀐 게 없으면 null */
export function changedFields(
  before: AdminExhibit,
  body: ExhibitCreate,
): Partial<ExhibitCreate> | null {
  const changed = Object.fromEntries(
    (Object.keys(body) as (keyof ExhibitCreate)[])
      .filter((key) => body[key] !== before[key])
      .map((key) => [key, body[key]]),
  );
  return Object.keys(changed).length ? changed : null;
}

export function saveFailure(error: unknown): {
  field?: 'number';
  message: string;
} {
  if (isApiError(error) && error.code === 'EXHIBIT_NUMBER_TAKEN')
    return {
      field: 'number',
      message: '이미 쓰는 번호예요. 숨긴 작품의 번호도 쓸 수 없어요.',
    };
  if (isApiError(error) && error.status === 404)
    return { message: '작품을 찾을 수 없어요. 목록을 다시 불러와주세요.' };
  if (isApiError(error) && error.status === 400)
    return { message: '입력한 값을 확인해주세요.' };
  return { message: '저장하지 못했어요. 다시 시도해주세요.' };
}

/** 올리기 전에 거른다. 파일 이름만 .mp3이고 형식이 비어 있는 경우도 MP3로 본다 */
export function audioFileProblem(file: File): string | null {
  const mp3 =
    file.type === AUDIO_CONTENT_TYPE ||
    (file.type === '' && file.name.toLowerCase().endsWith('.mp3'));
  if (!mp3) return 'MP3 파일만 올릴 수 있어요.';
  if (file.size === 0) return '빈 파일은 올릴 수 없어요.';
  if (file.size > MAX_AUDIO_BYTES) return '20MB 이하 MP3만 올릴 수 있어요.';
  return null;
}

export function audioFailure(error: unknown): string {
  if (isApiError(error) && error.code === 'FILE_TOO_LARGE')
    return '20MB 이하 MP3만 올릴 수 있어요.';
  if (isApiError(error) && error.code === 'UNSUPPORTED_FILE_FORMAT')
    return 'MP3 파일만 올릴 수 있어요.';
  return '음성을 올리지 못했어요. 다시 시도해주세요.';
}
