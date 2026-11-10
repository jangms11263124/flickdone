import { z } from 'zod';

/** docs/api.md 15장 작품 음성 안내 */
export const AUDIO_CONTENT_TYPE = 'audio/mpeg';
export const MAX_AUDIO_BYTES = 20 * 1024 * 1024;
/** audio-url이 만드는 키 모양. complete는 이 모양만 받는다 */
export const AUDIO_KEY_PATTERN = /^exhibits\/[0-9a-f]{32}\.mp3$/;

// 앞자리 0은 허용(007 = 7), 1~9999. Number()가 받는 1e3·0x10·공백은 막는다
const exhibitNumber = z.int().min(1).max(9999);
export const numberParamSchema = z.strictObject({
  number: z
    .string()
    .regex(/^\d{1,8}$/, '1~9999 숫자')
    .transform(Number)
    .pipe(exhibitNumber),
});

const title = z.string().trim().min(1).max(200);
const description = z.string().trim().min(1).max(5000);

export const exhibitCreateSchema = z.strictObject({
  number: exhibitNumber,
  title,
  description,
});
export const exhibitPatchSchema = z
  .strictObject({
    number: exhibitNumber,
    title,
    description,
    hidden: z.boolean().describe('true면 숨김, false면 다시 보임'),
  })
  .partial()
  .refine((body) => Object.keys(body).length > 0, '바꿀 값이 없습니다');
export const audioUrlRequestSchema = z.strictObject({
  contentType: z.literal(AUDIO_CONTENT_TYPE).describe('MP3만'),
  sizeBytes: z.int().min(1),
});
export const audioCompleteRequestSchema = z.strictObject({
  uploadKey: z.string().regex(AUDIO_KEY_PATTERN),
});

export const publicExhibitResponseSchema = z.strictObject({
  number: z.int(),
  title: z.string(),
  description: z.string(),
  audioUrl: z
    .string()
    .nullable()
    .describe('5분짜리 재생 주소. 음성을 아직 안 올렸으면 null'),
});
export const adminExhibitResponseSchema = z.strictObject({
  exhibitId: z.string(),
  number: z.int(),
  title: z.string(),
  description: z.string(),
  hasAudio: z.boolean(),
  hidden: z.boolean(),
  updatedAt: z.iso.datetime(),
});
export const adminExhibitsResponseSchema = z.strictObject({
  items: z.array(adminExhibitResponseSchema).describe('숨긴 작품 포함, 번호순'),
});
export const audioUrlResponseSchema = z.strictObject({
  uploadKey: z.string().describe('PUT 뒤 complete에 그대로 보낸다'),
  uploadUrl: z.string(),
  contentType: z.literal(AUDIO_CONTENT_TYPE),
  expiresAt: z.iso.datetime(),
});
