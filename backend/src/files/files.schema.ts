import { z } from 'zod';
import {
  analysisFailureReason,
  analysisJobStatus,
  fileFormat,
  fileKind,
  fileRejectReason,
  fileStatus,
  lengthUnit,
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

// 줄바꿈 같은 제어문자는 다운로드 헤더·로그를 깨므로 받지 않는다
const printable = (value: string) =>
  [...value].every((c) => {
    const code = c.codePointAt(0) ?? 0;
    return code >= 0x20 && code !== 0x7f;
  });

export const uploadUrlRequestSchema = z.strictObject({
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .refine(printable, '제어문자는 쓸 수 없습니다'),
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
