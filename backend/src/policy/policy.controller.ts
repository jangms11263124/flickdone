import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { z } from 'zod';
import { CurrentUser, RequireRoles, type AuthUser } from '../auth/auth.guard';
import { ApiErrors, openApiSchema } from '../common/openapi';
import { parseBody, ZodBody } from '../common/validation';
import { policyStatus } from '../db/schema';
import { PolicyService } from './policy.service';
import {
  finishesCreateSchema,
  finishesPatchSchema,
  machineCreateSchema,
  machinePatchSchema,
  materialsCreateSchema,
  materialsPatchSchema,
  policyPatchSchema,
  policySnapshotSchema,
  settingKeySchema,
  settingPatchSchema,
  settingWriteSchemas,
} from './policy.schema';

// 응답 형식 (문서용이자 e2e에서 실제 응답을 이 스키마로 확인)
export const publicMaterialsResponseSchema = z.strictObject({
  items: z.array(
    z.strictObject({
      code: z.string(),
      name: z.string(),
      minWallMm: z.number(),
      layerHeightsMm: z.array(z.number()).describe('고를 수 있는 레이어 두께'),
      finishes: z.array(z.string()).describe('고를 수 있는 후공정 code'),
    }),
  ),
});
export const publicFinishesResponseSchema = z.strictObject({
  items: z.array(
    z.strictObject({
      code: z.string(),
      name: z.string(),
      required: z.boolean(),
      leadTimeAddDays: z.int(),
    }),
  ),
});
export const policyResponseSchema = policySnapshotSchema.extend({
  version: z.string().describe('다음 수정 요청의 baseVersion'),
  changeNote: z.string().nullable(),
  effectiveFrom: z.iso.datetime(),
});
export const policyVersionResponseSchema = policyResponseSchema.extend({
  status: z.enum(policyStatus.enumValues),
});
export const policyVersionsResponseSchema = z.strictObject({
  items: z.array(
    z.strictObject({
      version: z.string(),
      status: z.enum(policyStatus.enumValues),
      changeNote: z.string().nullable(),
      effectiveFrom: z.iso.datetime(),
      publishedBy: z
        .strictObject({ publicId: z.string(), name: z.string().nullable() })
        .nullable(),
    }),
  ),
  page: z.int(),
  size: z.int(),
  total: z.int(),
});
const pageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  size: z.coerce.number().int().min(1).max(100).default(20),
});

const ok = (description: string) =>
  ApiOkResponse({
    description,
    schema: openApiSchema(policyResponseSchema, 'output'),
  });
const created = (description: string) =>
  ApiCreatedResponse({
    description,
    schema: openApiSchema(policyResponseSchema, 'output'),
  });
const readErrors = ApiErrors({
  401: 'LOGIN_REQUIRED · UNAUTHORIZED',
  403: 'FORBIDDEN',
});
const writeErrors = ApiErrors({
  400: 'VALIDATION_FAILED (저장 시 검증 포함)',
  401: 'LOGIN_REQUIRED · UNAUTHORIZED',
  403: 'FORBIDDEN',
  409: 'POLICY_VERSION_CONFLICT',
});

@ApiTags('재질·후공정')
@Controller()
export class PublicPolicyController {
  constructor(private readonly policy: PolicyService) {}

  @Get('materials')
  @ApiOkResponse({
    description: '활성 재질 목록',
    schema: openApiSchema(publicMaterialsResponseSchema, 'output'),
  })
  materials() {
    return this.policy.publicMaterials();
  }

  @Get('finishes')
  @ApiOkResponse({
    description: '활성 후공정 목록',
    schema: openApiSchema(publicFinishesResponseSchema, 'output'),
  })
  finishes() {
    return this.policy.publicFinishes();
  }
}

/** 수정은 모두 저장 1번 = 새 정책 버전 1개 (docs/api.md 9장) */
@ApiTags('정책 관리')
@ApiBearerAuth()
@Controller('admin')
export class AdminPolicyController {
  constructor(private readonly policy: PolicyService) {}

  @Get('policy')
  @RequireRoles('OPERATOR', 'ADMIN')
  @ok('현재 정책 전체 (비활성 포함)')
  @readErrors
  @ApiErrors({ 404: 'NOT_FOUND (정책이 아직 없음)' })
  current() {
    return this.policy.current();
  }

  @Patch('policy')
  @RequireRoles('ADMIN')
  @ApiBody({ schema: openApiSchema(policyPatchSchema) })
  @ok('재질·후공정·장비·설정을 한 번에 수정 (있는 code만)')
  @writeErrors
  patchPolicy(
    @CurrentUser() user: AuthUser,
    @Body(new ZodBody(policyPatchSchema))
    body: z.infer<typeof policyPatchSchema>,
  ) {
    const { baseVersion, changeNote, settings, ...update } = body;
    return this.policy.save(user, baseVersion, changeNote, {
      update,
      settings,
    });
  }

  @Post('materials')
  @RequireRoles('ADMIN')
  @ApiBody({ schema: openApiSchema(materialsCreateSchema) })
  @created('재질 추가')
  @writeErrors
  addMaterials(
    @CurrentUser() user: AuthUser,
    @Body(new ZodBody(materialsCreateSchema))
    body: z.infer<typeof materialsCreateSchema>,
  ) {
    return this.policy.save(user, body.baseVersion, body.changeNote, {
      add: { materials: body.materials },
    });
  }

  @Patch('materials')
  @RequireRoles('ADMIN')
  @ApiBody({ schema: openApiSchema(materialsPatchSchema) })
  @ok('재질 일괄 수정·비활성화')
  @writeErrors
  patchMaterials(
    @CurrentUser() user: AuthUser,
    @Body(new ZodBody(materialsPatchSchema))
    body: z.infer<typeof materialsPatchSchema>,
  ) {
    return this.policy.save(user, body.baseVersion, body.changeNote, {
      update: { materials: body.materials },
    });
  }

  @Post('finishes')
  @RequireRoles('ADMIN')
  @ApiBody({ schema: openApiSchema(finishesCreateSchema) })
  @created('후공정 추가')
  @writeErrors
  addFinishes(
    @CurrentUser() user: AuthUser,
    @Body(new ZodBody(finishesCreateSchema))
    body: z.infer<typeof finishesCreateSchema>,
  ) {
    return this.policy.save(user, body.baseVersion, body.changeNote, {
      add: { finishes: body.finishes },
    });
  }

  @Patch('finishes')
  @RequireRoles('ADMIN')
  @ApiBody({ schema: openApiSchema(finishesPatchSchema) })
  @ok('후공정 일괄 수정·비활성화')
  @writeErrors
  patchFinishes(
    @CurrentUser() user: AuthUser,
    @Body(new ZodBody(finishesPatchSchema))
    body: z.infer<typeof finishesPatchSchema>,
  ) {
    return this.policy.save(user, body.baseVersion, body.changeNote, {
      update: { finishes: body.finishes },
    });
  }

  @Post('machine-profiles')
  @RequireRoles('ADMIN')
  @ApiBody({ schema: openApiSchema(machineCreateSchema) })
  @created('장비 추가')
  @writeErrors
  addMachine(
    @CurrentUser() user: AuthUser,
    @Body(new ZodBody(machineCreateSchema))
    body: z.infer<typeof machineCreateSchema>,
  ) {
    return this.policy.save(user, body.baseVersion, body.changeNote, {
      add: { machineProfiles: [body.machineProfile] },
    });
  }

  @Patch('machine-profiles/:code')
  @RequireRoles('ADMIN')
  @ApiBody({ schema: openApiSchema(machinePatchSchema) })
  @ok('장비 수정·비활성화')
  @writeErrors
  patchMachine(
    @CurrentUser() user: AuthUser,
    @Param('code') code: string,
    @Body(new ZodBody(machinePatchSchema))
    body: z.infer<typeof machinePatchSchema>,
  ) {
    const { baseVersion, changeNote, ...fields } = body;
    return this.policy.save(user, baseVersion, changeNote, {
      update: { machineProfiles: [{ ...fields, code }] },
    });
  }

  @Patch('settings/:key')
  @RequireRoles('ADMIN')
  @ApiBody({ schema: openApiSchema(settingPatchSchema) })
  @ok(
    '설정 키 하나의 값 전체 교체 (키별 형식은 GET /admin/policy의 settings와 같음)',
  )
  @writeErrors
  patchSetting(
    @CurrentUser() user: AuthUser,
    @Param('key') rawKey: string,
    @Body(new ZodBody(settingPatchSchema))
    body: z.infer<typeof settingPatchSchema>,
  ) {
    const key = parseBody(z.object({ key: settingKeySchema }), {
      key: rawKey,
    }).key;
    const { value } = parseBody(z.object({ value: settingWriteSchemas[key] }), {
      value: body.value,
    });
    return this.policy.save(user, body.baseVersion, body.changeNote, {
      settings: { [key]: value },
    });
  }

  @Get('pricing-policies')
  @RequireRoles('OPERATOR', 'ADMIN')
  @ApiOkResponse({
    description: '정책 버전 이력 (최신순)',
    schema: openApiSchema(policyVersionsResponseSchema, 'output'),
  })
  @readErrors
  versions(
    @Query(new ZodBody(pageQuerySchema))
    query: z.infer<typeof pageQuerySchema>,
  ) {
    return this.policy.versions(query.page, query.size);
  }

  @Get('pricing-policies/:version')
  @RequireRoles('OPERATOR', 'ADMIN')
  @ApiOkResponse({
    description: '정책 버전 스냅샷',
    schema: openApiSchema(policyVersionResponseSchema, 'output'),
  })
  @readErrors
  @ApiErrors({ 404: 'NOT_FOUND' })
  version(@Param('version') version: string) {
    return this.policy.version(version);
  }
}
