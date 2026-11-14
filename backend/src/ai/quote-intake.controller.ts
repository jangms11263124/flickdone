import {
  Body,
  Controller,
  Delete,
  HttpCode,
  Param,
  ParseBoolPipe,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiTags,
  ApiResponse,
  ApiHeader,
  ApiQuery,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { ApiErrors, openApiSchema } from '../common/openapi';
import {
  commonPatchSchema,
  interpretSchema,
  itemCreateSchema,
  itemFileSchema,
  optionPatchSchema,
  quoteCreateSchema,
  interpretResponseSchema,
  quoteResponseSchema,
  addItemResponseSchema,
  reorderSchema,
} from './quote-intake.schema';
import { QuoteIntakeService } from './quote-intake.service';

@ApiTags('견적 AI 접수')
@ApiBearerAuth()
@ApiHeader({
  name: 'X-Requested-With',
  required: false,
  description: '비회원 세션 사용 시 XMLHttpRequest 필수',
})
@Controller('quotes')
export class QuoteIntakeController {
  constructor(private readonly intake: QuoteIntakeService) {}

  @Post()
  @ApiResponse({
    status: 201,
    schema: openApiSchema(quoteResponseSchema, 'output'),
  })
  @ApiBody({ schema: openApiSchema(quoteCreateSchema) })
  @ApiOperation({
    summary: 'AI 접수용 DRAFT 견적 생성 (가격 계산은 후속 모듈)',
  })
  create(@Req() request: Request, @Body() body: unknown) {
    return this.intake.create(request, body);
  }

  @Post(':quoteNo/items')
  @ApiResponse({
    status: 201,
    schema: openApiSchema(addItemResponseSchema, 'output'),
  })
  @ApiBody({ schema: openApiSchema(itemCreateSchema) })
  add(
    @Req() request: Request,
    @Param('quoteNo') quoteNo: string,
    @Body() body: unknown,
  ) {
    return this.intake.addItem(request, quoteNo, body);
  }

  @Put(':quoteNo/items/:itemNo/file')
  @ApiOperation({
    summary: 'DRAFT 품목의 파일 교체, 품목 번호와 제작 조건 유지',
  })
  @ApiBody({ schema: openApiSchema(itemFileSchema) })
  @ApiResponse({
    status: 200,
    schema: openApiSchema(quoteResponseSchema, 'output'),
  })
  @ApiResponse({
    status: 404,
    description: '소유한 견적·파일 또는 활성 품목 없음',
  })
  @ApiResponse({
    status: 409,
    description: 'QUOTE_NOT_EDITABLE · FILE_NOT_READY',
  })
  replaceFile(
    @Req() request: Request,
    @Param('quoteNo') quoteNo: string,
    @Param('itemNo', ParseIntPipe) itemNo: number,
    @Body() body: unknown,
  ) {
    return this.intake.replaceItemFile(request, quoteNo, itemNo, body);
  }

  @Delete(':quoteNo/items/:itemNo')
  @ApiOperation({ summary: 'DRAFT 품목 빼기 (원본 파일은 유지)' })
  @ApiResponse({
    status: 200,
    schema: openApiSchema(quoteResponseSchema, 'output'),
  })
  @ApiResponse({ status: 404, description: '견적 또는 활성 품목 없음' })
  @ApiResponse({ status: 409, description: 'QUOTE_NOT_EDITABLE' })
  @ApiQuery({
    name: 'keepQuote',
    required: false,
    type: Boolean,
    description:
      '마지막 품목을 빼도 견적을 지우지 않고 빈 DRAFT로 둔다 (확정 전 말로 만든 모델이 있는 모델 준비, 2026-11-14)',
  })
  removeItem(
    @Req() request: Request,
    @Param('quoteNo') quoteNo: string,
    @Param('itemNo', ParseIntPipe) itemNo: number,
    @Query('keepQuote', new ParseBoolPipe({ optional: true }))
    keepQuote?: boolean,
  ) {
    return this.intake.removeItem(request, quoteNo, itemNo, {
      keepQuote: keepQuote === true,
    });
  }

  @Delete(':quoteNo')
  @HttpCode(204)
  @ApiOperation({
    summary: '견적 버리기 (soft delete, DRAFT·QUOTED·EXPIRED·REJECTED)',
  })
  @ApiResponse({ status: 204, description: '견적 삭제 표시 완료, 본문 없음' })
  @ApiResponse({ status: 404, description: '견적 없음 또는 이미 버림' })
  @ApiResponse({
    status: 409,
    description: 'QUOTE_NOT_EDITABLE (IN_REVIEW·ACCEPTED)',
  })
  discard(@Req() request: Request, @Param('quoteNo') quoteNo: string) {
    return this.intake.discard(request, quoteNo);
  }

  @Patch(':quoteNo/items/:itemNo')
  @ApiResponse({
    status: 200,
    schema: openApiSchema(quoteResponseSchema, 'output'),
  })
  @ApiBody({ schema: openApiSchema(optionPatchSchema) })
  patch(
    @Req() request: Request,
    @Param('quoteNo') quoteNo: string,
    @Param('itemNo', ParseIntPipe) itemNo: number,
    @Body() body: unknown,
  ) {
    return this.intake.patchItem(request, quoteNo, itemNo, body);
  }

  @Patch(':quoteNo')
  @ApiResponse({
    status: 200,
    schema: openApiSchema(quoteResponseSchema, 'output'),
  })
  @ApiBody({ schema: openApiSchema(commonPatchSchema) })
  @ApiOperation({
    summary: '접수 메모·공통 납기 수정 (사양서 교체는 F1-04에서 연결)',
  })
  patchCommon(
    @Req() request: Request,
    @Param('quoteNo') quoteNo: string,
    @Body() body: unknown,
  ) {
    return this.intake.patchCommon(request, quoteNo, body);
  }

  @Post(':quoteNo/interpret')
  @HttpCode(200)
  @ApiResponse({
    status: 200,
    schema: openApiSchema(interpretResponseSchema, 'output'),
  })
  @ApiBody({ schema: openApiSchema(interpretSchema) })
  @ApiOperation({
    summary: 'AI 제안만 반환. 고객 PATCH 전에는 품목 옵션을 저장하지 않음',
  })
  interpret(
    @Req() request: Request,
    @Param('quoteNo') quoteNo: string,
    @Body() body: unknown,
  ) {
    return this.intake.interpret(request, quoteNo, body);
  }
}

/** 다시 견적은 주문 경로지만 견적을 만드는 규칙(번호·한도·파일 확인)이 이 모듈에 있어 여기 둔다 */
@ApiTags('주문')
@ApiBearerAuth()
@Controller('orders')
export class OrderReorderController {
  constructor(private readonly intake: QuoteIntakeService) {}

  @Post(':orderNo/reorder')
  @ApiBody({ schema: openApiSchema(reorderSchema), required: false })
  @ApiOperation({
    summary:
      '같은 파일로 다시 견적: 고른 주문 품목(생략 = 전 품목)을 새 DRAFT 견적 1장에. 원래 옵션은 items[].draftOptions, 작업 옵션은 지금 정책에서 고를 수 있는 값만. 가격은 견적 받기 때 현재 정책으로 계산. DRAFT 상한 없이 하루 생성 한도만',
  })
  @ApiResponse({
    status: 201,
    schema: openApiSchema(quoteResponseSchema, 'output'),
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED (itemNos 형식·중복·이 주문에 없는 번호)',
    401: 'LOGIN_REQUIRED · UNAUTHORIZED (비회원 불가)',
    403: 'FORBIDDEN (직원)',
    404: 'NOT_FOUND (남의 주문)',
    410: 'FILE_DELETED (details.itemNo)',
    422: 'FILE_INVALID (details.itemNo)',
    429: 'RATE_LIMITED (details.reason: DAILY_QUOTE_LIMIT)',
    503: 'AI_POLICY_NOT_CONFIGURED',
  })
  reorder(
    @Req() request: Request,
    @Param('orderNo') orderNo: string,
    @Body() body: unknown,
  ) {
    return this.intake.reorder(request, orderNo, body);
  }
}
