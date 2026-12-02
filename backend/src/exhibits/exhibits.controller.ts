import {
  applyDecorators,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import { CurrentUser, RequireRoles, type AuthUser } from '../auth/auth.guard';
import { ApiErrors, openApiSchema } from '../common/openapi';
import { ZodBody } from '../common/validation';
import { quoteResponseSchema } from '../ai/quote-intake.schema';
import {
  adminExhibitResponseSchema,
  adminExhibitsResponseSchema,
  audioCompleteRequestSchema,
  audioUrlRequestSchema,
  audioUrlResponseSchema,
  exhibitCreateSchema,
  exhibitPatchSchema,
  exhibitDonationEstimateSchema,
  imageCompleteRequestSchema,
  imageUrlRequestSchema,
  modelCompleteRequestSchema,
  modelUrlRequestSchema,
  publicExhibitResponseSchema,
  publicExhibitsResponseSchema,
  type CompleteRequest,
  type UploadUrlRequest,
} from './exhibits.schema';
import { ExhibitsService } from './exhibits.service';

const adminOk = (description: string) =>
  ApiOkResponse({
    description,
    schema: openApiSchema(adminExhibitResponseSchema, 'output'),
  });
const uploadUrlDocs = (types: string, max: string) =>
  applyDecorators(
    ApiCreatedResponse({
      description: `서명 PUT URL(5분). PUT의 Content-Type은 ${types}`,
      schema: openApiSchema(audioUrlResponseSchema, 'output'),
    }),
    ApiErrors({
      400: 'VALIDATION_FAILED (허용 형식이 아님)',
      404: 'NOT_FOUND',
      413: `FILE_TOO_LARGE (${max} 초과)`,
      503: 'STORAGE_UNAVAILABLE',
    }),
  );
const completeDocs = (what: string) =>
  applyDecorators(
    adminOk(`올린 ${what}을(를) 확인하고 작품에 연결 (이전 파일은 교체)`),
    ApiErrors({
      400: 'VALIDATION_FAILED · UNSUPPORTED_FILE_FORMAT',
      404: 'NOT_FOUND',
      409: 'UPLOAD_NOT_FOUND (PUT이 끝나지 않음)',
      413: 'FILE_TOO_LARGE',
      503: 'STORAGE_UNAVAILABLE',
    }),
  );

@ApiTags('작품')
@Controller('exhibits')
export class PublicExhibitsController {
  constructor(private readonly exhibits: ExhibitsService) {}

  @Get()
  @ApiOkResponse({
    description: '작품 목록: 번호·제목·사진 주소·주문 가능 여부 (로그인 없음)',
    schema: openApiSchema(publicExhibitsResponseSchema, 'output'),
  })
  @ApiErrors({ 429: 'RATE_LIMITED', 503: 'STORAGE_UNAVAILABLE' })
  list(@Req() request: Request) {
    return this.exhibits.listPublic(request);
  }

  @Get(':number')
  @ApiOkResponse({
    description:
      '번호로 작품 설명·음성·사진·3D 모델(mm) 주소와 주문 가능 여부 (로그인 없음)',
    schema: openApiSchema(publicExhibitResponseSchema, 'output'),
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED (1~9999 숫자가 아님)',
    404: 'NOT_FOUND (없거나 숨긴 번호)',
    429: 'RATE_LIMITED',
    503: 'STORAGE_UNAVAILABLE',
  })
  find(@Req() request: Request, @Param() params: unknown) {
    return this.exhibits.findPublic(request, params);
  }

  @Get(':number/donation-estimate')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({
    description:
      '기본 제작 조건 1개의 부가세 포함 기부 금액 조회. 로그인·견적 생성 없음',
    schema: openApiSchema(exhibitDonationEstimateSchema, 'output'),
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED',
    404: 'NOT_FOUND (없거나 숨긴 번호)',
    429: 'RATE_LIMITED',
    503: 'POLICY_UNAVAILABLE',
  })
  donationEstimate(@Req() request: Request, @Param() params: unknown) {
    return this.exhibits.donationEstimate(request, params);
  }

  @Post(':number/quote')
  @ApiBearerAuth()
  @ApiCreatedResponse({
    description:
      '운영자 기본 조건(수량 1)으로 DRAFT 견적 생성. 모델은 본인 파일로 복사돼 분석된다. 응답은 POST /quotes와 같음',
    schema: openApiSchema(quoteResponseSchema, 'output'),
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED · MATERIAL_FINISH_INCOMPATIBLE (단가 정책이 바뀌어 기본 조건이 맞지 않음)',
    401: 'LOGIN_REQUIRED · UNAUTHORIZED (비회원 불가)',
    403: 'FORBIDDEN (고객만)',
    404: 'NOT_FOUND (없거나 숨긴 번호)',
    409: 'EXHIBIT_NOT_ORDERABLE (모델·기본 조건·저작권 확인이 없음)',
    429: 'RATE_LIMITED (견적 한도)',
    503: 'STORAGE_UNAVAILABLE',
  })
  quote(@Req() request: Request, @Param() params: unknown) {
    return this.exhibits.quote(request, params);
  }
}

@ApiTags('작품')
@ApiBearerAuth()
@RequireRoles('OPERATOR', 'ADMIN')
@ApiErrors({
  401: 'LOGIN_REQUIRED · UNAUTHORIZED',
  403: 'FORBIDDEN',
})
@Controller('admin/exhibits')
export class AdminExhibitsController {
  constructor(private readonly exhibits: ExhibitsService) {}

  @Get()
  @ApiOkResponse({
    description: '작품 전체 (숨긴 작품 포함, 번호순)',
    schema: openApiSchema(adminExhibitsResponseSchema, 'output'),
  })
  list() {
    return this.exhibits.list();
  }

  @Post()
  @ApiBody({ schema: openApiSchema(exhibitCreateSchema) })
  @ApiCreatedResponse({
    description: '작품 등록 (음성은 따로 올린다)',
    schema: openApiSchema(adminExhibitResponseSchema, 'output'),
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED',
    409: 'EXHIBIT_NUMBER_TAKEN',
  })
  create(
    @Body(new ZodBody(exhibitCreateSchema))
    body: z.infer<typeof exhibitCreateSchema>,
  ) {
    return this.exhibits.create(body);
  }

  @Patch(':exhibitId')
  @ApiBody({ schema: openApiSchema(exhibitPatchSchema) })
  @adminOk(
    '번호·제목·설명·기본 견적 조건·저작권 확인 수정, 숨기기·다시 보이기 (보낸 값만)',
  )
  @ApiErrors({
    400: 'VALIDATION_FAILED · MATERIAL_FINISH_INCOMPATIBLE (기본 조건이 지금 정책에 맞지 않음)',
    404: 'NOT_FOUND',
    409: 'EXHIBIT_NUMBER_TAKEN · UPLOAD_NOT_FOUND (금액 계산용 모델 복사 실패)',
    503: 'STORAGE_UNAVAILABLE',
  })
  update(
    @CurrentUser() user: AuthUser,
    @Param('exhibitId') exhibitId: string,
    @Body(new ZodBody(exhibitPatchSchema))
    body: z.infer<typeof exhibitPatchSchema>,
  ) {
    return this.exhibits.update(exhibitId, body, user);
  }

  @Post(':exhibitId/audio-url')
  @ApiBody({ schema: openApiSchema(audioUrlRequestSchema) })
  @uploadUrlDocs('audio/mpeg', '20MB')
  audioUrl(
    @Param('exhibitId') exhibitId: string,
    @Body(new ZodBody(audioUrlRequestSchema)) body: UploadUrlRequest,
  ) {
    return this.exhibits.uploadUrl(exhibitId, 'audio', body);
  }

  @Post(':exhibitId/audio/complete')
  @HttpCode(200)
  @ApiBody({ schema: openApiSchema(audioCompleteRequestSchema) })
  @completeDocs('음성')
  completeAudio(
    @Param('exhibitId') exhibitId: string,
    @Body(new ZodBody(audioCompleteRequestSchema)) body: CompleteRequest,
  ) {
    return this.exhibits.complete(exhibitId, 'audio', body);
  }

  @Post(':exhibitId/image-url')
  @ApiBody({ schema: openApiSchema(imageUrlRequestSchema) })
  @uploadUrlDocs('image/jpeg·image/png·image/webp', '10MB')
  imageUrl(
    @Param('exhibitId') exhibitId: string,
    @Body(new ZodBody(imageUrlRequestSchema)) body: UploadUrlRequest,
  ) {
    return this.exhibits.uploadUrl(exhibitId, 'image', body);
  }

  @Post(':exhibitId/image/complete')
  @HttpCode(200)
  @ApiBody({ schema: openApiSchema(imageCompleteRequestSchema) })
  @completeDocs('사진')
  completeImage(
    @Param('exhibitId') exhibitId: string,
    @Body(new ZodBody(imageCompleteRequestSchema)) body: CompleteRequest,
  ) {
    return this.exhibits.complete(exhibitId, 'image', body);
  }

  @Post(':exhibitId/model-url')
  @ApiBody({ schema: openApiSchema(modelUrlRequestSchema) })
  @uploadUrlDocs('model/stl·model/obj (mm, 출력 크기 그대로)', '100MB')
  modelUrl(
    @Param('exhibitId') exhibitId: string,
    @Body(new ZodBody(modelUrlRequestSchema)) body: UploadUrlRequest,
  ) {
    return this.exhibits.uploadUrl(exhibitId, 'model', body);
  }

  @Post(':exhibitId/model/complete')
  @HttpCode(200)
  @ApiBody({ schema: openApiSchema(modelCompleteRequestSchema) })
  @completeDocs('3D 모델')
  completeModel(
    @CurrentUser() user: AuthUser,
    @Param('exhibitId') exhibitId: string,
    @Body(new ZodBody(modelCompleteRequestSchema)) body: CompleteRequest,
  ) {
    return this.exhibits.complete(exhibitId, 'model', body, user);
  }
}
