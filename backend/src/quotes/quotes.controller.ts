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
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ApiErrors, openApiSchema } from '../common/openapi';
import { QuoteService } from './quote.service';
import {
  estimateSchema,
  estimateResponseSchema,
  finalizeSchema,
  finalizeResponseSchema,
  quoteDetailSchema,
} from './quote.schema';

@ApiTags('견적')
@ApiBearerAuth()
@ApiHeader({
  name: 'X-Requested-With',
  required: false,
  description: '비회원 세션(쿠키)이면 필수, 비어 있지 않은 값',
})
@Controller('quotes')
export class QuotesController {
  constructor(private readonly quotes: QuoteService) {}
  @Get(':quoteNo')
  @ApiOperation({ summary: '접수 옵션 또는 현재 확정 리비전의 가격·DFM 조회' })
  @ApiResponse({
    status: 200,
    schema: openApiSchema(quoteDetailSchema, 'output'),
  })
  @ApiErrors({
    401: 'GUEST_SESSION_REQUIRED · UNAUTHORIZED',
    403: 'FORBIDDEN',
    404: 'NOT_FOUND',
  })
  get(@Req() req: Request, @Param('quoteNo') quoteNo: string) {
    return this.quotes.get(req, quoteNo);
  }

  @Post(':quoteNo/estimate')
  @HttpCode(200)
  @ApiOperation({
    summary: 'DFM·RAG·현재 정책으로 전체 견적 미리보기 (리비전 저장 없음)',
  })
  @ApiBody({ schema: openApiSchema(estimateSchema) })
  @ApiResponse({
    status: 200,
    schema: openApiSchema(estimateResponseSchema, 'output'),
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED · MATERIAL_FINISH_INCOMPATIBLE',
    401: 'GUEST_SESSION_REQUIRED · UNAUTHORIZED',
    403: 'FORBIDDEN',
    404: 'NOT_FOUND',
    409: 'QUOTE_NOT_READY · QUOTE_NOT_EDITABLE · FILE_NOT_READY',
    410: 'QUOTE_EXPIRED · FILE_DELETED',
    422: 'FILE_INVALID',
    429: 'RATE_LIMITED',
    503: 'POLICY_UNAVAILABLE',
  })
  estimate(
    @Req() req: Request,
    @Param('quoteNo') quoteNo: string,
    @Body() body: unknown,
  ) {
    return this.quotes.estimate(req, quoteNo, body);
  }

  @Post(':quoteNo/finalize')
  @ApiOperation({ summary: '견적 확정·리비전 저장 또는 운영자 검토 분기' })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiBody({ schema: openApiSchema(finalizeSchema) })
  @ApiResponse({
    status: 201,
    schema: openApiSchema(finalizeResponseSchema, 'output'),
    headers: {
      'Idempotent-Replayed': {
        description: '같은 키 재요청의 최초 응답 재생',
        schema: { type: 'string' },
      },
    },
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED · MATERIAL_FINISH_INCOMPATIBLE',
    401: 'GUEST_SESSION_REQUIRED · UNAUTHORIZED · LOGIN_REQUIRED',
    403: 'FORBIDDEN',
    404: 'NOT_FOUND',
    409: 'QUOTE_NOT_READY · QUOTE_NOT_EDITABLE · IDEMPOTENCY_KEY_REUSED · IDEMPOTENCY_KEY_IN_PROGRESS',
    410: 'FILE_DELETED',
    422: 'FILE_INVALID',
    503: 'POLICY_UNAVAILABLE',
  })
  async finalize(
    @Req() req: Request,
    @Param('quoteNo') quoteNo: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.quotes.finalize(req, quoteNo, body);
    res.status(result.status);
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    return result.body;
  }
}
