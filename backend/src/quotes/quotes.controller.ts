import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  Res,
  Sse,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiHeader,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ApiErrors, openApiSchema } from '../common/openapi';
import { quoteStatus } from '../db/schema';
import { QuoteService } from './quote.service';
import {
  estimateSchema,
  estimateResponseSchema,
  finalizeSchema,
  finalizeResponseSchema,
  quoteDetailSchema,
  quoteListResponseSchema,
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
  @Get()
  @ApiOperation({ summary: '내 견적 목록 (비회원은 현재 세션의 견적)' })
  @ApiQuery({
    name: 'page',
    required: false,
    schema: { type: 'integer', minimum: 1, default: 1 },
  })
  @ApiQuery({
    name: 'size',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
  })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: quoteStatus.enumValues,
    description:
      '없으면 전체. 기한이 지난 QUOTED는 EXPIRED로 본다. 버린 견적은 항상 제외, 최신 생성순',
  })
  @ApiResponse({
    status: 200,
    schema: openApiSchema(quoteListResponseSchema, 'output'),
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED',
    401: 'GUEST_SESSION_REQUIRED · UNAUTHORIZED',
    403: 'FORBIDDEN',
  })
  list(@Req() req: Request, @Query() query: unknown) {
    return this.quotes.list(req, query);
  }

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

  @Get(':quoteNo/pdf')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: '견적서 PDF (P1). 가격이 확정된 QUOTED·ACCEPTED·EXPIRED만',
    description:
      '품목별 단가·수량 할인·후공정비·품목 합계와 공급가·부가세·합계. 직원이 받아도 원가·마진은 넣지 않는다',
  })
  @ApiResponse({
    status: 200,
    content: {
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
    },
  })
  @ApiErrors({
    401: 'GUEST_SESSION_REQUIRED · UNAUTHORIZED',
    403: 'FORBIDDEN',
    404: 'NOT_FOUND',
    409: 'QUOTE_PDF_UNAVAILABLE',
  })
  async pdf(@Req() req: Request, @Param('quoteNo') quoteNo: string) {
    const { fileName, body } = await this.quotes.pdf(req, quoteNo);
    return new StreamableFile(body, {
      type: 'application/pdf',
      disposition: `attachment; filename="${fileName}"`,
    });
  }

  @Sse(':quoteNo/events')
  @ApiOperation({
    summary:
      '견적 변경 신호 (SSE). QUOTE_UPDATED를 받으면 GET /quotes/{quoteNo}로 다시 조회',
    description:
      '분석 완료·실패, 검토 결과 때 보낸다. 30초마다 주석 줄(: ping)로 연결을 유지한다. 신호를 놓칠 수 있어 분석 중에는 3초마다 다시 조회한다',
  })
  @ApiResponse({
    status: 200,
    content: {
      'text/event-stream': {
        schema: { type: 'string', example: 'data: {"type":"QUOTE_UPDATED"}' },
      },
    },
  })
  @ApiErrors({
    401: 'GUEST_SESSION_REQUIRED · UNAUTHORIZED',
    403: 'FORBIDDEN',
    404: 'NOT_FOUND',
  })
  events(@Req() req: Request, @Param('quoteNo') quoteNo: string) {
    return this.quotes.events(req, quoteNo);
  }

  @Post(':quoteNo/estimate')
  @HttpCode(200)
  @ApiOperation({
    summary: 'DFM·RAG·현재 정책으로 전체 견적 미리보기 (리비전 저장 없음)',
    description:
      '분석 중이거나 재질·수량이 빈 품목은 price: null(summary.partial: true)로 두고 준비된 품목만 계산',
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
    409: 'QUOTE_NOT_READY (계산 중 품목이 바뀜) · QUOTE_NOT_EDITABLE · FILE_NOT_READY',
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
