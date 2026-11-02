import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiHeader,
  ApiOkResponse,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ApiErrors, openApiSchema } from '../common/openapi';
import {
  modelJobCreateSchema,
  modelJobResponseSchema,
} from './model-jobs.schema';
import { ModelJobsService } from './model-jobs.service';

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
  constructor(private readonly jobs: ModelJobsService) {}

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
    429: 'RATE_LIMITED (details.reason: RATE_LIMIT)',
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

  @Get(':jobId')
  @ApiOkResponse({ schema: openApiSchema(modelJobResponseSchema, 'output') })
  get(@Req() request: Request, @Param('jobId') jobId: string) {
    return this.jobs.get(request, jobId);
  }

  @Post(':jobId/cancel')
  @HttpCode(200)
  @ApiOkResponse({ schema: openApiSchema(modelJobResponseSchema, 'output') })
  @ApiErrors({ 409: 'MODEL_JOB_FINISHED (이미 끝난 작업)' })
  cancel(@Req() request: Request, @Param('jobId') jobId: string) {
    return this.jobs.cancel(request, jobId);
  }
}
