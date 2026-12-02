import { z } from 'zod';
import { MAX_FILE_BYTES } from '../files/files.schema';

/**
 * docs/api.md 15장 작품 파일. 종류별 허용 형식(Content-Type → 확장자)과 상한.
 * 키는 exhibits/<32hex>.<확장자>이고, 확장자로 Content-Type을 다시 정한다
 */
export const EXHIBIT_ASSETS = {
  audio: {
    types: { 'audio/mpeg': 'mp3' },
    maxBytes: 20 * 1024 * 1024,
    label: '20MB 이하 MP3',
  },
  image: {
    types: { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' },
    maxBytes: 10 * 1024 * 1024,
    label: '10MB 이하 JPEG·PNG·WebP',
  },
  // 고객 파일로 복사해 견적에 쓰므로 고객 업로드와 같은 형식·상한
  model: {
    types: { 'model/stl': 'stl', 'model/obj': 'obj' },
    maxBytes: MAX_FILE_BYTES,
    label: '100MB 이하 STL·OBJ',
  },
} as const;
export type ExhibitAsset = keyof typeof EXHIBIT_ASSETS;

export const MAX_AUDIO_BYTES = EXHIBIT_ASSETS.audio.maxBytes;

const contentTypes = (asset: ExhibitAsset) =>
  Object.keys(EXHIBIT_ASSETS[asset].types) as [string, ...string[]];
const extensions = (asset: ExhibitAsset) =>
  Object.values(EXHIBIT_ASSETS[asset].types) as string[];
/** upload-url이 만드는 키 모양. complete는 이 모양만 받는다 */
export const assetKeyPattern = (asset: ExhibitAsset) =>
  new RegExp(
    String.raw`^exhibits/[0-9a-f]{32}\.(${extensions(asset).join('|')})$`,
  );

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
const artist = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .nullable()
  .describe('작가. 작자 미상이면 null');
const description = z.string().trim().min(1).max(5000);

export const exhibitCreateSchema = z.strictObject({
  number: exhibitNumber,
  title,
  artist: artist.optional(),
  description,
});
const quoteDefaultsSchema = z.strictObject({
  materialCode: z.string().min(1).max(32),
  finishCodes: z.array(z.string().min(1).max(32)).max(20).default([]),
  layerHeightMm: z
    .number()
    .positive()
    .nullable()
    .default(null)
    .describe('null이면 장비 기본값'),
});
export const exhibitPatchSchema = z
  .strictObject({
    number: exhibitNumber,
    title,
    artist,
    description,
    hidden: z.boolean().describe('true면 숨김, false면 다시 보임'),
    quoteDefaults: quoteDefaultsSchema
      .nullable()
      .describe(
        '주문하기의 기본 견적 조건(수량 1). 지금 단가 정책으로 검사. null이면 주문을 막는다',
      ),
    rightsNote: z
      .string()
      .trim()
      .min(1)
      .max(2000)
      .nullable()
      .describe(
        '저작권 확인 근거. 적으면 확인 시각을 기록하고, null이면 확인을 취소해 주문을 막는다',
      ),
  })
  .partial()
  .refine((body) => Object.keys(body).length > 0, '바꿀 값이 없습니다');

const uploadUrlRequest = (asset: ExhibitAsset) =>
  z.strictObject({
    contentType: z
      .enum(contentTypes(asset))
      .describe(EXHIBIT_ASSETS[asset].label),
    sizeBytes: z.int().min(1),
  });
const completeRequest = (asset: ExhibitAsset) =>
  z.strictObject({ uploadKey: z.string().regex(assetKeyPattern(asset)) });
export const audioUrlRequestSchema = uploadUrlRequest('audio');
export const imageUrlRequestSchema = uploadUrlRequest('image');
export const modelUrlRequestSchema = uploadUrlRequest('model');
export const audioCompleteRequestSchema = completeRequest('audio');
export const imageCompleteRequestSchema = completeRequest('image');
export const modelCompleteRequestSchema = completeRequest('model');
export type UploadUrlRequest = z.infer<typeof audioUrlRequestSchema>;
export type CompleteRequest = z.infer<typeof audioCompleteRequestSchema>;

const imageUrl = z
  .string()
  .nullable()
  .describe('5분짜리 사진 주소. 사진을 아직 안 올렸으면 null');
const orderable = z
  .boolean()
  .describe('숨기지 않음·모델·기본 조건·저작권 확인이 다 있으면 true');

export const publicExhibitResponseSchema = z.strictObject({
  number: z.int(),
  title: z.string(),
  artist: z.string().nullable(),
  description: z.string(),
  audioUrl: z
    .string()
    .nullable()
    .describe('5분짜리 재생 주소. 음성을 아직 안 올렸으면 null'),
  imageUrl,
  modelUrl: z
    .string()
    .nullable()
    .describe(
      '5분짜리 3D 화면용 미리보기 주소(mm, 10만 면 이하 binary STL, 출력용 원본 아님). 모델이 없거나 저작권 확인(rightsConfirmedAt) 전이거나 작품 분석이 아직 미리보기를 만들지 않았으면 null (S15P31D110-452)',
    ),
  modelFormat: z
    .enum(['STL', 'OBJ'])
    .nullable()
    .describe('지금은 늘 STL(화면용 미리보기). modelUrl이 null이면 null'),
  orderable,
});
export const publicExhibitsResponseSchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        number: z.int(),
        title: z.string(),
        artist: z.string().nullable(),
        imageUrl,
        orderable,
      }),
    )
    .describe('숨긴 작품 빼고 번호순'),
});
/** 공개 페이지의 기본 제작 조건 1개 금액. 원가·개인 견적·파일 식별자는 공개하지 않는다. */
export const exhibitDonationEstimateSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('READY'),
    amountKrw: z
      .int()
      .positive()
      .describe('현재 견적 엔진의 부가세 포함 합계(원)'),
    quantity: z.literal(1),
    vatIncluded: z.literal(true),
    materialName: z.string(),
    finishNames: z.array(z.string()),
    layerHeightMm: z.number().positive(),
  }),
  z.strictObject({ status: z.literal('PREPARING') }),
  z.strictObject({
    status: z.literal('UNAVAILABLE'),
    reason: z.enum([
      'MODEL_MISSING',
      'CONDITIONS_UNAVAILABLE',
      'ANALYSIS_REQUIRED',
      'REVIEW_REQUIRED',
    ]),
  }),
]);
export type ExhibitDonationEstimate = z.infer<
  typeof exhibitDonationEstimateSchema
>;

export const adminExhibitResponseSchema = z.strictObject({
  exhibitId: z.string(),
  number: z.int(),
  title: z.string(),
  artist: z.string().nullable(),
  description: z.string(),
  hasAudio: z.boolean(),
  hasImage: z.boolean(),
  hasModel: z.boolean(),
  quoteDefaults: z
    .strictObject({
      materialCode: z.string(),
      finishCodes: z.array(z.string()),
      layerHeightMm: z.number().nullable(),
    })
    .nullable(),
  rightsNote: z.string().nullable(),
  rightsConfirmedAt: z.iso.datetime().nullable(),
  orderable,
  hidden: z.boolean(),
  updatedAt: z.iso.datetime(),
});
export const adminExhibitsResponseSchema = z.strictObject({
  items: z.array(adminExhibitResponseSchema).describe('숨긴 작품 포함, 번호순'),
});
export const audioUrlResponseSchema = z.strictObject({
  uploadKey: z.string().describe('PUT 뒤 complete에 그대로 보낸다'),
  uploadUrl: z.string(),
  contentType: z.string().describe('PUT에 그대로 쓸 Content-Type'),
  expiresAt: z.iso.datetime(),
});
