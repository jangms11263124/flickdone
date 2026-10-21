import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiTags,
  ApiResponse,
  ApiHeader,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { openApiSchema } from '../common/openapi';
import {
  commonPatchSchema,
  interpretSchema,
  itemCreateSchema,
  optionPatchSchema,
  quoteCreateSchema,
  interpretResponseSchema,
  quoteResponseSchema,
  addItemResponseSchema,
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

  @Get(':quoteNo')
  @ApiResponse({
    status: 200,
    schema: openApiSchema(quoteResponseSchema, 'output'),
  })
  @ApiOperation({
    summary: '저장된 견적 접수 옵션 조회 (가격·DFM 상세는 후속 모듈)',
  })
  get(@Req() request: Request, @Param('quoteNo') quoteNo: string) {
    return this.intake.get(request, quoteNo);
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
