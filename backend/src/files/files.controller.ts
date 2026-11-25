import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiHeader,
  ApiOkResponse,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { ApiErrors, openApiSchema } from '../common/openapi';
import { FileAnalysisService } from './file-analysis.service';
import {
  analysisResponseSchema,
  downloadUrlResponseSchema,
  fileRenameRequestSchema,
  fileResponseSchema,
  uploadUrlRequestSchema,
  uploadUrlResponseSchema,
} from './files.schema';
import { FilesService } from './files.service';

/** docs/api.md 3장 파일·형상 분석 (회원 Authorization 또는 비회원 세션 쿠키) */
@ApiTags('파일')
@ApiBearerAuth()
@ApiHeader({
  name: 'X-Requested-With',
  required: false,
  description: '비회원 세션 쿠키로 요청할 때 필수 (XMLHttpRequest)',
})
@ApiErrors({
  401: 'GUEST_SESSION_REQUIRED (로그인·비회원 세션 없음) / UNAUTHORIZED',
  403: 'FORBIDDEN (X-Requested-With 없음, 고객이 아닌 계정의 업로드·이름 바꾸기)',
  404: 'NOT_FOUND (없거나 남의 파일)',
})
@Controller('files')
export class FilesController {
  constructor(
    private readonly files: FilesService,
    private readonly analyses: FileAnalysisService,
  ) {}

  @Post('upload-url')
  @ApiBody({ schema: openApiSchema(uploadUrlRequestSchema) })
  @ApiResponse({
    status: 201,
    description: '서명 PUT URL(5분). PUT의 Content-Type은 contentType 값',
    schema: openApiSchema(uploadUrlResponseSchema, 'output'),
  })
  @ApiErrors({
    400: 'UNSUPPORTED_FILE_FORMAT / VALIDATION_FAILED',
    413: 'FILE_TOO_LARGE (100MB 초과)',
    429: 'RATE_LIMITED (details.reason: GUEST_FILE_LIMIT · RATE_LIMIT)',
    503: 'STORAGE_UNAVAILABLE',
  })
  createUploadUrl(@Req() request: Request, @Body() body: unknown) {
    return this.files.createUploadUrl(request, body);
  }

  @Post(':fileId/complete')
  @HttpCode(200)
  @ApiOkResponse({ schema: openApiSchema(fileResponseSchema, 'output') })
  @ApiErrors({
    400: 'UNSUPPORTED_FILE_FORMAT',
    409: 'UPLOAD_NOT_FOUND (PUT이 끝나지 않음) · FILE_NOT_READY (다른 요청이 복사 중, 잠시 뒤 같은 요청을 다시)',
    410: 'FILE_DELETED',
    413: 'FILE_TOO_LARGE',
    503: 'STORAGE_UNAVAILABLE (Retry-After 뒤 같은 요청을 다시)',
  })
  complete(@Req() request: Request, @Param('fileId') fileId: string) {
    return this.files.complete(request, fileId);
  }

  @Get(':fileId')
  @ApiOkResponse({ schema: openApiSchema(fileResponseSchema, 'output') })
  get(@Req() request: Request, @Param('fileId') fileId: string) {
    return this.files.get(request, fileId);
  }

  @Patch(':fileId')
  @ApiBody({ schema: openApiSchema(fileRenameRequestSchema) })
  @ApiOkResponse({
    description:
      '모델 파일 이름 바꾸기(고객). 확장자는 파일 형식대로 서버가 붙인다. 견적·주문 상태와 상관없이 바꿀 수 있다',
    schema: openApiSchema(fileResponseSchema, 'output'),
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED (이름 비었음·100자 초과·쓸 수 없는 글자)',
    404: 'NOT_FOUND (없거나 남의 파일, 사양서)',
    410: 'FILE_DELETED (삭제·정리된 파일)',
  })
  rename(
    @Req() request: Request,
    @Param('fileId') fileId: string,
    @Body() body: unknown,
  ) {
    return this.files.rename(request, fileId, body);
  }

  @Get(':fileId/analysis')
  @ApiOkResponse({
    description: '분석 상태 + 가장 최근 계산 가능한 결과 (사양서는 404)',
    schema: openApiSchema(analysisResponseSchema, 'output'),
  })
  analysis(@Req() request: Request, @Param('fileId') fileId: string) {
    return this.analyses.get(request, fileId);
  }

  @Get(':fileId/download-url')
  @ApiQuery({ name: 'purpose', required: false, enum: ['PREVIEW'] })
  @ApiOkResponse({
    description:
      '서명 GET URL(purpose=PREVIEW는 5분, 원본 내려받기는 1시간). 응답은 형식별 Content-Type + attachment',
    schema: openApiSchema(downloadUrlResponseSchema, 'output'),
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED (purpose)',
    403: 'FORBIDDEN (X-Requested-With 없음) · FILE_DOWNLOAD_NOT_ALLOWED (고객이 직접 올리지 않은 파일(말로 만든 결과 · 작품 복사본)의 원본. PREVIEW는 허용)',
    409: 'FILE_NOT_READY (업로드 완료 전, 또는 고객이 직접 올리지 않은 파일의 화면용 미리보기를 만드는 중 details.reason PREVIEW_PENDING) · PREVIEW_UNAVAILABLE (그 미리보기가 없고 분석도 끝남, 원본으로 넘어가지 않음)',
    410: 'FILE_DELETED',
    503: 'STORAGE_UNAVAILABLE',
  })
  downloadUrl(
    @Req() request: Request,
    @Param('fileId') fileId: string,
    @Query() query: unknown,
  ) {
    return this.files.downloadUrl(request, fileId, query);
  }

  @Post(':fileId/reanalyze')
  @HttpCode(202)
  @ApiResponse({
    status: 202,
    description: '새 분석 작업(QUEUED)을 만든 뒤의 분석 상태',
    schema: openApiSchema(analysisResponseSchema, 'output'),
  })
  @ApiErrors({
    409: 'ANALYSIS_IN_PROGRESS · ANALYSIS_NOT_RETRYABLE',
    410: 'FILE_DELETED',
    429: 'RATE_LIMITED (details.reason: REANALYZE_LIMIT, 파일당 하루 3번)',
  })
  reanalyze(@Req() request: Request, @Param('fileId') fileId: string) {
    return this.analyses.reanalyze(request, fileId);
  }
}
