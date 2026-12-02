import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
  Res,
  Sse,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ApiErrors, openApiSchema } from '../common/openapi';
import {
  modelJobAcceptSchema,
  modelJobAcceptedSchema,
  modelJobCreateSchema,
  modelJobPreviewUrlsSchema,
  modelJobResponseSchema,
} from './model-jobs.schema';
import { ModelJobsService } from './model-jobs.service';
import { ModelJobResultsService } from './model-job-results.service';
import { ModelInterpretationService } from './model-interpretation.service';
import { interpretationResponseSchema } from '../ai/nl3d-interpretation.types';
import { modelInterpretRequestSchema } from './model-interpretation.schema';

/** docs/api.md 14장 자연어 3D 작업 (회원 고객만) */
@ApiTags('자연어 3D 작업')
@ApiBearerAuth()
@ApiErrors({
  401: 'LOGIN_REQUIRED · UNAUTHORIZED',
  403: 'FORBIDDEN (고객이 아닌 계정)',
  404: 'NOT_FOUND (없거나 남의 작업·파일)',
})
@Controller('model-jobs')
export class ModelJobsController {
  constructor(
    private readonly jobs: ModelJobsService,
    private readonly interpretation: ModelInterpretationService,
    private readonly results: ModelJobResultsService,
  ) {}

  @Post('interpret')
  @HttpCode(200)
  @ApiOperation({ summary: '고객 문장을 3D 작업 계획·되물음·지원 불가로 해석' })
  @ApiBody({ schema: openApiSchema(modelInterpretRequestSchema) })
  @ApiOkResponse({
    schema: openApiSchema(interpretationResponseSchema, 'output'),
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED',
    409: 'FILE_NOT_READY',
    410: 'FILE_DELETED',
    422: 'FILE_INVALID',
    429: 'RATE_LIMITED (details.reason: RATE_LIMIT, 시간당 30회)',
    503: 'AI_UNAVAILABLE (Retry-After: 5)',
  })
  interpret(@Req() request: Request, @Body() body: unknown) {
    return this.interpretation.interpret(request, body);
  }

  @Post()
  @ApiBody({ schema: openApiSchema(modelJobCreateSchema) })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiResponse({
    status: 202,
    description:
      '확정한 계획으로 작업 접수. 결과는 조회로 확인한다. 같은 키 재요청은 최초 응답 재생',
    schema: openApiSchema(modelJobResponseSchema, 'output'),
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED (계획 범위·원본 파일·크기)',
    409: 'MODEL_JOB_IN_PROGRESS · IDEMPOTENCY_KEY_REUSED · IDEMPOTENCY_KEY_IN_PROGRESS',
    410: 'FILE_DELETED',
    422: 'FILE_INVALID',
    429: 'RATE_LIMITED (details.reason: RATE_LIMIT 시간당 접수 한도 · QUEUE_FULL GPU 대기열 가득, details.queued)',
  })
  async create(
    @Req() request: Request,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.jobs.create(request, body);
    response.status(result.status);
    if (result.replayed) response.setHeader('Idempotent-Replayed', 'true');
    return result.body;
  }

  // ':jobId'보다 먼저 등록해야 'active'가 작업 번호로 잡히지 않는다
  @Get('active')
  @ApiOperation({
    summary:
      '진행 중인 내 작업 (없으면 204). 접수 응답을 놓쳤을 때 작업 번호를 되찾는다',
  })
  @ApiOkResponse({ schema: openApiSchema(modelJobResponseSchema, 'output') })
  @ApiResponse({ status: 204, description: '진행 중인 작업 없음' })
  async active(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const job = await this.jobs.active(request);
    if (!job) response.status(204);
    return job ?? undefined;
  }

  @Get(':jobId')
  @ApiOkResponse({ schema: openApiSchema(modelJobResponseSchema, 'output') })
  get(@Req() request: Request, @Param('jobId') jobId: string) {
    return this.jobs.get(request, jobId);
  }

  @Sse(':jobId/events')
  @ApiOperation({
    summary:
      '작업 변경 신호 (SSE). MODEL_JOB_UPDATED를 받으면 GET /model-jobs/{jobId}로 다시 조회',
    description:
      '상태·진행 단계가 바뀔 때와 신호 연결이 다시 붙을 때 보낸다. 30초마다 {"type":"PING"} 이벤트를 보낸다(주석 줄이 아니라 화면이 감시할 수 있음). 화면은 연결을 먼저 열고 조회하며, 열릴 때마다 다시 조회하고, 60초 동안 이벤트가 없으면 다시 연결한다. 고정 간격 조회는 하지 않는다',
  })
  @ApiResponse({
    status: 200,
    content: {
      'text/event-stream': {
        schema: {
          type: 'string',
          example: 'data: {"type":"MODEL_JOB_UPDATED"}',
        },
      },
    },
  })
  events(@Req() request: Request, @Param('jobId') jobId: string) {
    return this.jobs.events(request, jobId);
  }

  @Post(':jobId/cancel')
  @HttpCode(200)
  @ApiOkResponse({ schema: openApiSchema(modelJobResponseSchema, 'output') })
  @ApiErrors({ 409: 'MODEL_JOB_FINISHED (이미 끝난 작업)' })
  cancel(@Req() request: Request, @Param('jobId') jobId: string) {
    return this.jobs.cancel(request, jobId);
  }

  @Post(':jobId/accept')
  @HttpCode(200)
  @ApiOperation({
    summary:
      '다 만든 결과(result.stl)를 내 MODEL 파일로 등록 (견적 품목에 넣는다)',
    description:
      '고객이 이 모양으로 진행할 때만 부른다. 결과를 새 키로 복사해 단위 MM 파일로 등록하고 형상 분석을 건다. 파일 이름은 본문 fileName(선택), 없으면 원본 이름_수정·생성 대상 이름·작업 번호 순. 다시 부르면 같은 fileId(이름도 그대로), 등록한 파일을 지웠으면 새 파일을 등록한다',
  })
  @ApiBody({ required: false, schema: openApiSchema(modelJobAcceptSchema) })
  @ApiOkResponse({ schema: openApiSchema(modelJobAcceptedSchema, 'output') })
  @ApiErrors({
    400: 'VALIDATION_FAILED (fileName 길이·쓸 수 없는 글자, details.fields)',
    409: 'MODEL_JOB_NOT_SUCCEEDED (다 만들지 않았거나 실패·취소, details.status)',
    410: 'MODEL_JOB_RESULT_GONE (결과 파일이 저장소에 없음)',
    503: 'STORAGE_UNAVAILABLE (Retry-After: 5)',
  })
  accept(
    @Req() request: Request,
    @Param('jobId') jobId: string,
    @Body() body: unknown,
  ) {
    return this.results.accept(request, jobId, body);
  }

  @Get(':jobId/preview-url')
  @ApiOperation({
    summary:
      '결과 미리보기 서명 URL (5분): 출력될 모습 preview.glb, 그림 concept.png',
    description:
      '다 만든 작업만. 정밀 편집은 GPU 단계가 없어 conceptImageUrl이 null이다. 색 있는 모양(baked.glb)은 주지 않는다(S15P31D110-452). expiresAt 전에 다시 받는다',
  })
  @ApiOkResponse({
    schema: openApiSchema(modelJobPreviewUrlsSchema, 'output'),
  })
  @ApiErrors({
    409: 'MODEL_JOB_NOT_SUCCEEDED (details.status)',
    410: 'MODEL_JOB_RESULT_GONE (저장된 결과에 미리보기 파일이 없음)',
    503: 'STORAGE_UNAVAILABLE (저장소 설정 없음)',
  })
  previewUrls(@Req() request: Request, @Param('jobId') jobId: string) {
    return this.results.previewUrls(request, jobId);
  }
}
