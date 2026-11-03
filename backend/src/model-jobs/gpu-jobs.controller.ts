import { Body, Controller, HttpCode, Param, Post, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { RequireScopes } from '../auth/auth.guard';
import { ApiErrors, openApiSchema } from '../common/openapi';
import {
  gpuClaimResponseSchema,
  gpuClaimSchema,
  gpuCompleteSchema,
  gpuFailSchema,
  gpuHeartbeatResponseSchema,
  gpuHeartbeatSchema,
  gpuJobStatusResponseSchema,
  gpuTransferUrlsResponseSchema,
  gpuTransferUrlsSchema,
} from './gpu-jobs.schema';
import { GpuJobsService } from './gpu-jobs.service';

/**
 * docs/api.md 14.2 GPU 워커 내부 API. SSAFY GPU 서버는 NAT 뒤라 NestJS가 먼저 부를 수 없어 워커가 가져간다
 * (계약 1.1·6.1). 서비스 토큰 `GPU_WORKER` 범위만 통과한다
 */
@ApiTags('자연어 3D GPU 워커 (내부)')
@ApiBearerAuth()
@ApiErrors({
  401: 'UNAUTHORIZED (서비스 토큰 없음·폐기)',
  403: 'FORBIDDEN (GPU_WORKER 범위 없음)',
})
@RequireScopes('GPU_WORKER')
@Controller('internal/gpu/jobs')
export class GpuJobsController {
  constructor(private readonly jobs: GpuJobsService) {}

  @Post('claim')
  @HttpCode(200)
  @ApiOperation({
    summary: '가장 오래 기다린 GPU 작업 하나를 점유. 없으면 204',
  })
  @ApiBody({ schema: openApiSchema(gpuClaimSchema) })
  @ApiOkResponse({ schema: openApiSchema(gpuClaimResponseSchema, 'output') })
  @ApiResponse({ status: 204, description: '대기 작업 없음. 5초 뒤 다시' })
  async claim(
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const claimed = await this.jobs.claim(body);
    if (!claimed) response.status(204);
    return claimed ?? undefined;
  }

  @Post(':jobId/transfer-urls')
  @HttpCode(200)
  @ApiOperation({ summary: '원본 GET·결과 PUT 서명 URL (5분)' })
  @ApiBody({ schema: openApiSchema(gpuTransferUrlsSchema) })
  @ApiOkResponse({
    schema: openApiSchema(gpuTransferUrlsResponseSchema, 'output'),
  })
  @ApiErrors({
    404: 'NOT_FOUND',
    409: 'ATTEMPT_STALE',
    410: 'FILE_DELETED',
    503: 'STORAGE_UNAVAILABLE',
  })
  transferUrls(@Param('jobId') jobId: string, @Body() body: unknown) {
    return this.jobs.transferUrls(jobId, body);
  }

  @Post(':jobId/heartbeat')
  @HttpCode(200)
  @ApiOperation({
    summary: '점유 기한 연장(90초). 응답으로 취소 여부를 받는다',
  })
  @ApiBody({ schema: openApiSchema(gpuHeartbeatSchema) })
  @ApiOkResponse({
    schema: openApiSchema(gpuHeartbeatResponseSchema, 'output'),
  })
  @ApiErrors({ 404: 'NOT_FOUND', 409: 'ATTEMPT_STALE' })
  heartbeat(@Param('jobId') jobId: string, @Body() body: unknown) {
    return this.jobs.heartbeat(jobId, body);
  }

  @Post(':jobId/complete')
  @HttpCode(200)
  @ApiOperation({
    summary:
      '결과 보고 → CPU 단계 대기. 같은 attemptId 재전송은 처음 결과 그대로',
  })
  @ApiBody({ schema: openApiSchema(gpuCompleteSchema) })
  @ApiOkResponse({
    schema: openApiSchema(gpuJobStatusResponseSchema, 'output'),
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED (형태 편집의 mmPerUnit 누락)',
    404: 'NOT_FOUND',
    409: 'ATTEMPT_STALE · GPU_OUTPUT_MISSING',
  })
  complete(@Param('jobId') jobId: string, @Body() body: unknown) {
    return this.jobs.complete(jobId, body);
  }

  @Post(':jobId/fail')
  @HttpCode(200)
  @ApiOperation({
    summary: '실패 보고. transient이면 시도가 남은 동안 다시 대기열로',
  })
  @ApiBody({ schema: openApiSchema(gpuFailSchema) })
  @ApiOkResponse({
    schema: openApiSchema(gpuJobStatusResponseSchema, 'output'),
  })
  @ApiErrors({ 404: 'NOT_FOUND', 409: 'ATTEMPT_STALE' })
  fail(@Param('jobId') jobId: string, @Body() body: unknown) {
    return this.jobs.fail(jobId, body);
  }
}
