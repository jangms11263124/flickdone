import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOkResponse,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { z } from 'zod';
import { CurrentUser, RequireRoles, type AuthUser } from '../auth/auth.guard';
import { ApiErrors, openApiSchema } from '../common/openapi';
import { ZodBody } from '../common/validation';
import { reviewTaskStatus } from '../db/schema';
import {
  adjustBodySchema,
  approveBodySchema,
  rejectBodySchema,
  reviewResolutionResponseSchema,
  reviewTaskDetailResponseSchema,
  reviewTaskListQuerySchema,
  reviewTaskListResponseSchema,
} from './review-task.schema';
import { ReviewTaskService } from './review-task.service';

const authErrors = ApiErrors({
  401: 'LOGIN_REQUIRED · UNAUTHORIZED',
  403: 'FORBIDDEN',
});
const resolved = (description: string) =>
  ApiOkResponse({
    description,
    schema: openApiSchema(reviewResolutionResponseSchema, 'output'),
  });

/** 견적 검토 큐 (docs/api.md 6장). 담당자 지정 없이 운영자가 목록에서 바로 처리 */
@ApiTags('견적 검토')
@ApiBearerAuth()
@Controller('admin/review-tasks')
export class ReviewTasksController {
  constructor(private readonly reviews: ReviewTaskService) {}

  @Get()
  @RequireRoles('OPERATOR', 'ADMIN')
  @ApiQuery({
    name: 'status',
    required: false,
    enum: reviewTaskStatus.enumValues,
    description: '기본 OPEN',
  })
  @ApiQuery({
    name: 'reason',
    required: false,
    type: String,
    description: '분기 사유 코드 (예: HIGH_AMOUNT)',
  })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'size', required: false, type: Number, example: 20 })
  @ApiOkResponse({
    description: '검토 목록 (먼저 들어온 순)',
    schema: openApiSchema(reviewTaskListResponseSchema, 'output'),
  })
  @authErrors
  @ApiErrors({ 400: 'VALIDATION_FAILED' })
  list(
    @Query(new ZodBody(reviewTaskListQuerySchema))
    query: z.infer<typeof reviewTaskListQuerySchema>,
  ) {
    return this.reviews.list(query);
  }

  @Get(':taskId')
  @RequireRoles('OPERATOR', 'ADMIN')
  @ApiOkResponse({
    description: '검토 건 상세 (원가·마진·RAG·DFM·분석 오류·AI 호출 포함)',
    schema: openApiSchema(reviewTaskDetailResponseSchema, 'output'),
  })
  @authErrors
  @ApiErrors({ 404: 'NOT_FOUND' })
  detail(@Param('taskId') taskId: string) {
    return this.reviews.detail(taskId);
  }

  @Post(':taskId/approve')
  @HttpCode(200)
  @RequireRoles('OPERATOR', 'ADMIN')
  @ApiBody({ schema: openApiSchema(approveBodySchema), required: false })
  @resolved('승인 → 견적 QUOTED, 유효기간 새로 시작')
  @authErrors
  @ApiErrors({
    400: 'VALIDATION_FAILED (비활성화된 재질·후공정 품목, details.itemNos)',
    404: 'NOT_FOUND',
    409: 'QUOTE_PRICE_REQUIRED (details.itemNos) · REVIEW_ALREADY_RESOLVED · PROHIBITED_KEYWORD_REJECT_ONLY (금지 키워드 사유, 반려만 가능) · FILE_NOT_READY (details.itemNo)',
    410: 'FILE_DELETED (details.itemNo)',
    422: 'FILE_INVALID (details.itemNo)',
  })
  approve(
    @CurrentUser() user: AuthUser,
    @Param('taskId') taskId: string,
    @Body(new ZodBody(approveBodySchema))
    body: z.infer<typeof approveBodySchema>,
  ) {
    return this.reviews.approve(user, taskId, body.note);
  }

  @Post(':taskId/adjust')
  @HttpCode(200)
  @RequireRoles('OPERATOR', 'ADMIN')
  @ApiBody({ schema: openApiSchema(adjustBodySchema) })
  @resolved(
    '조정 → 운영자 리비전 1개 + 견적 QUOTED, 유효기간 새로 시작. 목록에 없는 품목은 현재 옵션으로 다시 계산',
  )
  @authErrors
  @ApiErrors({
    400: 'VALIDATION_FAILED (품목 번호·옵션·수동 입력, details.itemNo) · MATERIAL_FINISH_INCOMPATIBLE',
    404: 'NOT_FOUND',
    409: 'REVIEW_ALREADY_RESOLVED · PROHIBITED_KEYWORD_REJECT_ONLY (금지 키워드 사유, 반려만 가능) · QUOTE_NOT_READY (분석 중, details.itemNos) · UNIT_CONVERSION_REQUIRED (details.itemNo)',
    410: 'FILE_DELETED (details.itemNo)',
    422: 'FILE_INVALID (details.itemNo)',
    503: 'POLICY_UNAVAILABLE',
  })
  adjust(
    @CurrentUser() user: AuthUser,
    @Param('taskId') taskId: string,
    @Body(new ZodBody(adjustBodySchema))
    body: z.infer<typeof adjustBodySchema>,
  ) {
    return this.reviews.adjust(user, taskId, body);
  }

  @Post(':taskId/reject')
  @HttpCode(200)
  @RequireRoles('OPERATOR', 'ADMIN')
  @ApiBody({ schema: openApiSchema(rejectBodySchema) })
  @resolved('반려 → 견적 REJECTED (사유 필수)')
  @authErrors
  @ApiErrors({
    400: 'VALIDATION_FAILED',
    404: 'NOT_FOUND',
    409: 'REVIEW_ALREADY_RESOLVED',
  })
  reject(
    @CurrentUser() user: AuthUser,
    @Param('taskId') taskId: string,
    @Body(new ZodBody(rejectBodySchema))
    body: z.infer<typeof rejectBodySchema>,
  ) {
    return this.reviews.reject(user, taskId, body.reason, body.note);
  }
}
