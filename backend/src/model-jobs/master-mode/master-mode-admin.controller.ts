import { Body, Controller, Get, HttpCode, Patch, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { z } from 'zod';
import {
  CurrentUser,
  RequireRoles,
  type AuthUser,
} from '../../auth/auth.guard';
import { ApiErrors, openApiSchema } from '../../common/openapi';
import { ZodBody } from '../../common/validation';
import {
  dfmCheckStatusSchema,
  demoModelCompleteSchema,
  demoModelUrlRequestSchema,
  demoModelUrlResponseSchema,
  demoSettingsPatchSchema,
  demoSettingsResponseSchema,
} from './master-mode-admin.schema';
import { MasterModeAdminService } from './master-mode-admin.service';

const settingsOk = (description: string) =>
  ApiOkResponse({
    description,
    schema: openApiSchema(demoSettingsResponseSchema, 'output'),
  });

/** 말로 만들기 마스터 모드 (관리자 전용, docs/api.md 14장 마스터 모드) */
@ApiTags('자연어 3D 작업')
@ApiBearerAuth()
@RequireRoles('ADMIN')
@ApiErrors({
  401: 'LOGIN_REQUIRED · UNAUTHORIZED',
  403: 'FORBIDDEN (관리자가 아닌 계정)',
})
@Controller('admin/master-mode')
export class MasterModeAdminController {
  constructor(private readonly admin: MasterModeAdminService) {}

  @Get()
  @settingsOk(
    '마스터 모드 설정 · 모델 · 미리 돌린 형상 분석 판정 · 켤 수 없는 까닭',
  )
  view() {
    return this.admin.view();
  }

  /** 백오피스 모든 화면의 'DFM 검증 꺼짐' 배너용. 운영자도 읽는다(바꾸기는 관리자 PATCH만) */
  @Get('dfm-check')
  @RequireRoles('OPERATOR', 'ADMIN')
  @ApiOkResponse({
    description: '견적 DFM 검증 켜짐 여부와 마지막으로 바꾼 시각',
    schema: openApiSchema(dfmCheckStatusSchema, 'output'),
  })
  dfmCheck() {
    return this.admin.dfmCheck();
  }

  @Patch()
  @ApiBody({ schema: openApiSchema(demoSettingsPatchSchema) })
  @settingsOk('켜기 · 끄기, 기다릴 초, 이름, 고객 (보낸 값만)')
  @ApiErrors({
    400: 'VALIDATION_FAILED (고객 계정이 아닌 이메일 포함)',
    409: 'MASTER_MODE_NOT_READY (details.blockers: 켤 수 없는 까닭)',
  })
  update(
    @CurrentUser() user: AuthUser,
    @Body(new ZodBody(demoSettingsPatchSchema))
    body: z.infer<typeof demoSettingsPatchSchema>,
  ) {
    return this.admin.update(user, body);
  }

  @Post('model-url')
  @HttpCode(200)
  @ApiBody({ schema: openApiSchema(demoModelUrlRequestSchema) })
  @ApiOkResponse({
    description: 'mm STL(50MB 이하)을 올릴 5분짜리 서명 PUT 주소',
    schema: openApiSchema(demoModelUrlResponseSchema, 'output'),
  })
  @ApiErrors({ 400: 'VALIDATION_FAILED', 503: 'STORAGE_UNAVAILABLE' })
  modelUrl(
    @Body(new ZodBody(demoModelUrlRequestSchema))
    body: z.infer<typeof demoModelUrlRequestSchema>,
  ) {
    return this.admin.modelUrl(body.sizeBytes);
  }

  @Post('model/complete')
  @HttpCode(200)
  @ApiBody({ schema: openApiSchema(demoModelCompleteSchema) })
  @settingsOk(
    '올린 STL로 시연 모델을 바꾼다: 크기 측정 · 미리보기 생성 · 형상 분석 요청. 분석이 끝날 때까지 마스터 모드는 꺼진다',
  )
  @ApiErrors({
    400: 'VALIDATION_FAILED',
    409: 'UPLOAD_NOT_FOUND',
    413: 'FILE_TOO_LARGE',
    422: 'FILE_INVALID (STL이 아니거나 가장 긴 변이 5~200mm 밖)',
    503: 'STORAGE_UNAVAILABLE',
  })
  completeModel(
    @CurrentUser() user: AuthUser,
    @Body(new ZodBody(demoModelCompleteSchema))
    body: z.infer<typeof demoModelCompleteSchema>,
  ) {
    return this.admin.completeModel(user, body.uploadKey, body.fileName);
  }

  @Post('model/reanalyze')
  @HttpCode(200)
  @settingsOk(
    '지금 시연 모델을 다시 분석한다(배포로 분석기 버전이 바뀌었을 때). 이미 분석 중이면 그대로. 켜짐 · 꺼짐은 바꾸지 않는다',
  )
  @ApiErrors({ 409: 'MASTER_MODE_NO_MODEL (올린 시연 모델이 없음)' })
  reanalyze(@CurrentUser() user: AuthUser) {
    return this.admin.reanalyze(user);
  }
}
