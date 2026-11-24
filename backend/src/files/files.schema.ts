import { z } from 'zod';
import {
  analysisFailureReason,
  analysisJobStatus,
  fileFormat,
  fileKind,
  fileRejectReason,
  fileStatus,
  lengthUnit,
  measuredTarget,
  repairStatus,
} from '../db/schema';
import type { FileFormat } from '../storage/object-storage';

/** 업로드 상한 100MB (docs/api.md 3장) */
export const MAX_FILE_BYTES = 100 * 1024 * 1024;
/** 비회원 세션당 파일 수 (업로드 중 포함, docs/api.md 2장 남용 방지) */
export const GUEST_FILE_LIMIT = 20;

type FileKind = (typeof fileKind.enumValues)[number];

const EXTENSIONS: Record<string, FileFormat> = {
  stl: 'STL',
  obj: 'OBJ',
  pdf: 'PDF',
  png: 'PNG',
  jpg: 'JPG',
  jpeg: 'JPG',
};
const KIND_FORMATS: Record<FileKind, readonly FileFormat[]> = {
  MODEL: ['STL', 'OBJ'],
  SPEC_DOC: ['PDF', 'PNG', 'JPG'],
};

/** 파일 이름의 확장자(대소문자 무시)로 형식을 정한다. 종류와 맞지 않거나 모르는 확장자면 null */
export function fileFormatOf(
  fileName: string,
  kind: FileKind,
): FileFormat | null {
  const dot = fileName.lastIndexOf('.');
  if (dot < 0) return null;
  const extension = fileName.slice(dot + 1).toLowerCase();
  const format = Object.hasOwn(EXTENSIONS, extension)
    ? EXTENSIONS[extension]
    : undefined;
  return format && KIND_FORMATS[kind].includes(format) ? format : null;
}

/**
 * 파일 이름에 섞인 제어문자(줄바꿈 등). 다운로드 헤더·로그를 깨므로 파일 이름에 받지 않는다.
 * 업로드가 쓰고, 말로 만들기 결과 이름·파일 이름 바꾸기는 `hasForbiddenFileNameChar`로 함께 본다
 */
export const hasControlChar = (value: string) =>
  [...value].some((c) => {
    const code = c.codePointAt(0) ?? 0;
    return code < 0x20 || code === 0x7f;
  });

const RESERVED_FILE_NAME_CHARS = String.raw`\/:*?"<>|`;
/** 파일 이름에 쓸 수 없는 글자: 경로 구분·Windows 예약 문자·제어문자(업로드와 같은 규칙) */
export function hasForbiddenFileNameChar(value: string) {
  return (
    hasControlChar(value) ||
    [...value].some((c) => RESERVED_FILE_NAME_CHARS.includes(c))
  );
}

export const uploadUrlRequestSchema = z.strictObject({
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .refine((value) => !hasControlChar(value), '제어문자는 쓸 수 없습니다'),
  // 상한 초과는 400이 아닌 413이라 서비스에서 따로 본다
  sizeBytes: z.number().int().min(1),
  kind: z.enum(fileKind.enumValues),
  unit: z.enum(lengthUnit.enumValues),
});

export const uploadUrlResponseSchema = z.strictObject({
  fileId: z.string(),
  uploadUrl: z.url(),
  // PUT 요청의 Content-Type은 이 값이어야 한다 (서명에 고정)
  contentType: z.string(),
  expiresAt: z.iso.datetime(),
});

/** 파일 상태 (`GET /files/{fileId}`, `complete` 응답). 거절·삭제도 오류 대신 상태로 보여 준다 (ERD 1.9) */
export const fileResponseSchema = z.strictObject({
  fileId: z.string(),
  kind: z.enum(fileKind.enumValues),
  format: z.enum(fileFormat.enumValues),
  fileName: z.string().nullable(),
  sizeBytes: z.number().int().nullable(),
  unit: z.enum(lengthUnit.enumValues),
  status: z.enum(fileStatus.enumValues),
  rejectReason: z.enum(fileRejectReason.enumValues).nullable(),
  deletedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  analysis: z
    .strictObject({
      status: z.enum(analysisJobStatus.enumValues),
      failureReason: z.enum(analysisFailureReason.enumValues).nullable(),
    })
    .nullable(),
});
export type FileResponse = z.infer<typeof fileResponseSchema>;

/** 파일 이름 줄기(확장자 뺀 이름) 상한 (QA 8번 이름 바꾸기) */
export const FILE_NAME_STEM_MAX = 100;
const MODEL_EXTENSION_SUFFIX = /\.(stl|obj)$/i;

/** `PATCH /files/{fileId}` 요청: 모델 파일 이름 바꾸기. 확장자는 서버가 파일 형식대로 붙인다 */
export const fileRenameRequestSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(FILE_NAME_STEM_MAX + '.stl'.length)
    // 끝의 .stl·.obj를 한 번 떼고 줄기를 본다: ".stl"만 보내면 400, 줄기 100자 + .stl은 통과.
    // 이어진 띄어쓰기는 한 칸으로 줄인다(QA 5차 4번). 탭·줄바꿈은 그대로 두어 아래에서 거절한다
    .transform((value) =>
      value.replace(MODEL_EXTENSION_SUFFIX, '').trim().replace(/ {2,}/g, ' '),
    )
    .pipe(
      z
        .string()
        .min(1, '확장자 말고 이름이 있어야 합니다')
        .max(FILE_NAME_STEM_MAX)
        .refine(
          (value) => !hasForbiddenFileNameChar(value),
          '파일 이름에 쓸 수 없는 글자가 있습니다',
        ),
    )
    .describe(
      String.raw`새 이름(확장자를 뺀 줄기, 앞뒤 공백 제거 후 1~100자). 끝의 .stl·.obj는 있어도 없어도 되고, 서버가 파일 형식에 맞는 확장자를 붙인다. \ / : * ? " < > | 와 제어문자는 쓸 수 없다`,
    ),
});
export type FileRenameCommand = z.infer<typeof fileRenameRequestSchema>;

export const downloadUrlQuerySchema = z.object({
  // PREVIEW: 미리보기 메시가 있으면 그것, 없으면 원본 (docs/api.md 3장)
  purpose: z.enum(['PREVIEW']).optional(),
});

export const downloadUrlResponseSchema = z.strictObject({
  url: z.url(),
  expiresAt: z.iso.datetime(),
  // 실제로 준 파일
  source: z.enum(['ORIGINAL', 'PREVIEW']),
  // 모델 제작 결과의 STL은 Z-up이다. 생략하면 기존 업로드 표시 방향을 유지한다.
  upAxis: z.enum(['Z']).optional(),
});

export const analysisNoticeCodes = [
  'SLOW',
  'ANALYSIS_FAILED',
  // 시간 · 메모리 상한으로 분석을 끝내지 못한 복잡한 모델. 다시 분석해도 같아 재분석 대신 검토 요청을 안내한다
  'COMPLEX_MODEL',
  'PARSE_ERROR',
  'REPAIR_FAILED',
] as const;

/**
 * 분석 상태·결과 (`GET /files/{fileId}/analysis`, 재분석 응답). status 등은 가장 최근 작업, 측정값은 가장 최근
 * 계산 가능한 결과(없으면 가장 최근 성공 결과를 computable: false로). 측정값은 mm 기준 (docs/api.md 3장, ERD 3.6)
 */
export const analysisResponseSchema = z.strictObject({
  // 업로드 완료 전이라 작업이 없으면 null
  status: z.enum(analysisJobStatus.enumValues).nullable(),
  attempts: z.number().int().nullable(),
  failureReason: z.enum(analysisFailureReason.enumValues).nullable(),
  measuredTarget: z.enum(measuredTarget.enumValues).nullable(),
  repairStatus: z.enum(repairStatus.enumValues).nullable(),
  bboxMm: z
    .strictObject({ x: z.number(), y: z.number(), z: z.number() })
    .nullable(),
  volumeMm3: z.number().nullable(),
  surfaceAreaMm2: z.number().nullable(),
  // 원본 방향 기준 (0~1). 출력 방향 값은 견적 DFM OVERHANG 항목의 measured
  overhangRatio: z.number().nullable(),
  isWatertight: z.boolean().nullable(),
  isManifold: z.boolean().nullable(),
  hasSelfIntersection: z.boolean().nullable(),
  computable: z.boolean(),
  // 고객 안내 (계산 가능한 결과가 없을 때만, docs/api.md 3장 고객 안내)
  notice: z
    .strictObject({ code: z.enum(analysisNoticeCodes), message: z.string() })
    .nullable(),
  // 고객 재분석(POST /files/{fileId}/reanalyze)을 지금 할 수 있는지 (하루 3번 포함)
  canRetry: z.boolean(),
  // 운영자·관리자 응답에만: 같은 analysis_key 결과를 재사용했는지
  reused: z.boolean().optional(),
});
export type AnalysisResponse = z.infer<typeof analysisResponseSchema>;
