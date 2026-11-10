import {
  Body,
  Controller,
  Get,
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
import { RequireRoles } from '../auth/auth.guard';
import { ApiErrors, openApiSchema } from '../common/openapi';
import { ZodBody } from '../common/validation';
import {
  adminExhibitResponseSchema,
  adminExhibitsResponseSchema,
  audioCompleteRequestSchema,
  audioUrlRequestSchema,
  audioUrlResponseSchema,
  exhibitCreateSchema,
  exhibitPatchSchema,
  publicExhibitResponseSchema,
} from './exhibits.schema';
import { ExhibitsService } from './exhibits.service';

const adminOk = (description: string) =>
  ApiOkResponse({
    description,
    schema: openApiSchema(adminExhibitResponseSchema, 'output'),
  });

@ApiTags('작품 음성 안내')
@Controller('exhibits')
export class PublicExhibitsController {
  constructor(private readonly exhibits: ExhibitsService) {}

  @Get(':number')
  @ApiOkResponse({
    description: '번호로 작품 설명·음성 재생 주소 (로그인 없음)',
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
}

@ApiTags('작품 음성 안내')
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
  @adminOk('번호·제목·설명 수정, 숨기기·다시 보이기 (보낸 값만)')
  @ApiErrors({
    400: 'VALIDATION_FAILED',
    404: 'NOT_FOUND',
    409: 'EXHIBIT_NUMBER_TAKEN',
  })
  update(
    @Param('exhibitId') exhibitId: string,
    @Body(new ZodBody(exhibitPatchSchema))
    body: z.infer<typeof exhibitPatchSchema>,
  ) {
    return this.exhibits.update(exhibitId, body);
  }

  @Post(':exhibitId/audio-url')
  @ApiBody({ schema: openApiSchema(audioUrlRequestSchema) })
  @ApiCreatedResponse({
    description: '서명 PUT URL(5분). PUT의 Content-Type은 audio/mpeg',
    schema: openApiSchema(audioUrlResponseSchema, 'output'),
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED (MP3가 아님)',
    404: 'NOT_FOUND',
    413: 'FILE_TOO_LARGE (20MB 초과)',
    503: 'STORAGE_UNAVAILABLE',
  })
  audioUrl(
    @Param('exhibitId') exhibitId: string,
    @Body(new ZodBody(audioUrlRequestSchema))
    body: z.infer<typeof audioUrlRequestSchema>,
  ) {
    return this.exhibits.audioUploadUrl(exhibitId, body);
  }

  @Post(':exhibitId/audio/complete')
  @HttpCode(200)
  @ApiBody({ schema: openApiSchema(audioCompleteRequestSchema) })
  @adminOk('올린 음성을 확인하고 작품에 연결 (이전 음성은 교체)')
  @ApiErrors({
    400: 'VALIDATION_FAILED · UNSUPPORTED_FILE_FORMAT',
    404: 'NOT_FOUND',
    409: 'UPLOAD_NOT_FOUND (PUT이 끝나지 않음)',
    413: 'FILE_TOO_LARGE',
    503: 'STORAGE_UNAVAILABLE',
  })
  completeAudio(
    @Param('exhibitId') exhibitId: string,
    @Body(new ZodBody(audioCompleteRequestSchema))
    body: z.infer<typeof audioCompleteRequestSchema>,
  ) {
    return this.exhibits.completeAudio(exhibitId, body);
  }
}
