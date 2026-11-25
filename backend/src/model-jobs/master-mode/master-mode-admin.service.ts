import { randomBytes } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { lockActor, type AuthUser } from '../../auth/auth.guard';
import { publicId } from '../../auth/auth-crypto';
import { ApiError } from '../../common/api-error';
import type { Tx } from '../../common/idempotency.service';
import { uuidv7 } from '../../common/uuid';
import { DRIZZLE, type Db } from '../../db/drizzle.module';
import {
  analysisJobs,
  masterModeSettings,
  uploadedFiles,
  users,
} from '../../db/schema';
import { enqueueAnalysis } from '../../files/analysis-request';
import {
  CONTENT_TYPES,
  newObjectKey,
  ObjectStorage,
  SIGNED_URL_TTL_SECONDS,
  StorageUnavailableError,
} from '../../storage/object-storage';
import {
  DEMO_MODEL_MAX_BYTES,
  DEMO_SIZE_RANGE,
  DEMO_SOURCE_UPLOAD_PREFIX,
  demoMeshSchema,
  type DemoMesh,
} from './master-mode';
import type {
  DemoSettingsPatch,
  DemoSettingsResponse,
  DfmCheckStatus,
} from './master-mode-admin.schema';
import { MasterModeService } from './master-mode.service';
import { parseStl, StlParseError, toGlb } from './stl-mesh';

const invalid = (path: string, reason: string) =>
  new ApiError(
    HttpStatus.BAD_REQUEST,
    'VALIDATION_FAILED',
    '요청 형식이 올바르지 않습니다',
    { fields: [{ path, reason }] },
  );

/** 관리자 화면의 마스터 모드 설정 · 모델 올리기 (docs/api.md 14장 마스터 모드) */
@Injectable()
export class MasterModeAdminService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly storage: ObjectStorage,
    private readonly demo: MasterModeService,
  ) {}

  /** 백오피스 배너용 DFM 검증 상태. 설정 행이 없으면 켜짐 */
  async dfmCheck(): Promise<DfmCheckStatus> {
    const settings = await this.demo.settings(this.db);
    return {
      dfmCheckEnabled: settings.dfmCheckEnabled,
      updatedAt:
        settings.updatedAt.getTime() === 0
          ? null
          : settings.updatedAt.toISOString(),
    };
  }

  async view(db: Db | Tx = this.db): Promise<DemoSettingsResponse> {
    const settings = await this.demo.settings(db);
    const customers = settings.customerIds.length
      ? await db
          .select({ id: users.id, email: users.email, name: users.name })
          .from(users)
          .where(inArray(users.id, settings.customerIds))
      : [];
    const state = await this.demo.readiness(db, settings);
    const mesh = demoMeshSchema.safeParse(settings.mesh);
    return {
      enabled: settings.enabled,
      dfmCheckEnabled: settings.dfmCheckEnabled,
      delaySeconds: settings.delaySeconds,
      subjectKo: settings.subjectKo,
      // 저장한 순서대로 (지운 계정은 빠진다)
      customers: settings.customerIds.flatMap((id) => {
        const row = customers.find((c) => c.id === id);
        return row ? [{ email: row.email, name: row.name }] : [];
      }),
      model: mesh.success
        ? {
            fileName: settings.modelName,
            bboxMm: mesh.data.bboxMm,
            triangleCount: mesh.data.triangleCount,
            analysisStatus:
              'analysisStatus' in state
                ? (state.analysisStatus as NonNullable<
                    DemoSettingsResponse['model']
                  >['analysisStatus'])
                : 'SUCCEEDED',
          }
        : null,
      blockers: 'blockers' in state ? state.blockers : [],
      updatedAt:
        settings.updatedAt.getTime() === 0
          ? null
          : settings.updatedAt.toISOString(),
    };
  }

  /**
   * 보낸 값만 바꾼다. 켜기는 막는 까닭이 없을 때만 (모델 분석이 끝났고 이름 · 고객이 있음).
   * DFM 검증만 바꾸는 요청은 시연 준비와 상관없이 저장한다(시연 모델이 없어도 끄고 켤 수 있다)
   */
  async update(user: AuthUser, patch: DemoSettingsPatch) {
    return this.db.transaction(async (tx) => {
      await lockActor(tx, user);
      const current = await this.locked(tx);
      const customerIds = patch.customerEmails
        ? await this.customerIds(tx, patch.customerEmails)
        : current.customerIds;
      const next = {
        enabled: patch.enabled ?? current.enabled,
        delaySeconds: patch.delaySeconds ?? current.delaySeconds,
        subjectKo: patch.subjectKo ?? current.subjectKo,
        customerIds,
        dfmCheckEnabled: patch.dfmCheckEnabled ?? current.dfmCheckEnabled,
      };
      const demoChanged = Object.keys(patch).some(
        (key) => key !== 'dfmCheckEnabled',
      );
      if (next.enabled && demoChanged) {
        const state = await this.demo.readiness(tx, { ...current, ...next });
        if ('blockers' in state)
          throw new ApiError(
            HttpStatus.CONFLICT,
            'MASTER_MODE_NOT_READY',
            '마스터 모드를 켤 수 없습니다. 모델 분석 · 이름 · 고객을 확인해 주세요',
            { blockers: state.blockers },
          );
      }
      await this.save(tx, user, next);
      return this.view(tx);
    });
  }

  /** 이메일 → 고객 계정. 없거나 고객이 아니면 그 칸을 알려 준다 */
  private async customerIds(tx: Tx, emails: string[]): Promise<string[]> {
    const unique = [...new Set(emails)];
    const rows = unique.length
      ? await tx
          .select({ id: users.id, email: users.email, role: users.role })
          .from(users)
          .where(and(inArray(users.email, unique), isNull(users.deletedAt)))
      : [];
    return unique.map((email, index) => {
      const row = rows.find((r) => r.email === email);
      if (row?.role !== 'CUSTOMER')
        throw invalid(`customerEmails.${index}`, '고객 계정 이메일이 아닙니다');
      return row.id;
    });
  }

  /** 5분짜리 서명 PUT (mm STL만). complete 전까지 설정에 연결하지 않는다 */
  async modelUrl(sizeBytes: number) {
    const uploadKey = `master-mode/${randomBytes(16).toString('hex')}.stl`;
    const expiresAt = new Date(Date.now() + SIGNED_URL_TTL_SECONDS * 1000);
    const uploadUrl = await this.storage.presignPut(uploadKey, {
      contentType: CONTENT_TYPES.STL,
      sizeBytes,
    });
    return {
      uploadKey,
      uploadUrl,
      contentType: CONTENT_TYPES.STL,
      expiresAt: expiresAt.toISOString(),
    };
  }

  /**
   * 올린 STL을 확인하고 시연 모델로 바꾼다: 크기를 재고 미리보기(GLB)를 만들고, 분석용 파일로 복사해
   * 형상 분석을 바로 건다. 모델을 바꾸면 분석이 끝날 때까지 쓸 수 없으므로 마스터 모드를 끈다
   */
  async completeModel(user: AuthUser, uploadKey: string, fileName: string) {
    const object = await this.storage.head(uploadKey);
    if (!object)
      throw new ApiError(
        HttpStatus.CONFLICT,
        'UPLOAD_NOT_FOUND',
        '파일 업로드가 끝나지 않았습니다',
      );
    if (object.sizeBytes > DEMO_MODEL_MAX_BYTES)
      throw new ApiError(
        HttpStatus.PAYLOAD_TOO_LARGE,
        'FILE_TOO_LARGE',
        '50MB 이하 STL만 올릴 수 있습니다',
      );
    const bytes = await this.storage.read(uploadKey, DEMO_MODEL_MAX_BYTES);
    if (!bytes) throw new StorageUnavailableError();
    const mesh = this.measure(bytes);
    const previewKey = uploadKey.replace(/\.stl$/, '.glb');
    await this.storage.write(
      previewKey,
      toGlb(mesh.parsed),
      'model/gltf-binary',
    );
    const storageKey = newObjectKey('files', 'STL');
    if (!(await this.storage.copy(uploadKey, storageKey)))
      throw new StorageUnavailableError();
    return this.db.transaction(async (tx) => {
      await lockActor(tx, user);
      const current = await this.locked(tx);
      const id = uuidv7();
      await tx.insert(uploadedFiles).values({
        id,
        publicId: publicId('fil'),
        ownerId: user.id,
        kind: 'MODEL',
        format: 'STL',
        originalName: fileName,
        uploadKey: `${DEMO_SOURCE_UPLOAD_PREFIX}${uploadKey}`,
        storageKey,
        sizeBytes: object.sizeBytes,
        unit: 'MM',
        status: 'UPLOADED',
      });
      await enqueueAnalysis(
        tx,
        {
          id,
          storageKey,
          unit: 'MM',
          uploadKey: `${DEMO_SOURCE_UPLOAD_PREFIX}${uploadKey}`,
        },
        'UPLOAD',
      );
      await this.save(tx, user, {
        enabled: false,
        delaySeconds: current.delaySeconds,
        subjectKo: current.subjectKo,
        customerIds: current.customerIds,
        sourceFileId: id,
        previewKey,
        modelName: fileName,
        mesh: mesh.summary,
      });
      return this.view(tx);
    });
  }

  /**
   * 지금 시연 모델을 다시 분석한다(STL을 다시 올리지 않고). 배포로 분석기 버전이 바뀌어 옛 결과를 쓸 수 없을 때 쓴다.
   * 이미 분석 중이면 그대로 둔다. 켜짐 · 꺼짐은 바꾸지 않는다: 분석이 끝나면 켜져 있던 마스터 모드가 다시 동작한다
   */
  async reanalyze(user: AuthUser) {
    return this.db.transaction(async (tx) => {
      await lockActor(tx, user);
      const current = await this.locked(tx);
      const [source] = current.sourceFileId
        ? await tx
            .select()
            .from(uploadedFiles)
            .where(eq(uploadedFiles.id, current.sourceFileId))
            .for('update')
        : [];
      if (!source?.storageKey || source.deletedAt)
        throw new ApiError(
          HttpStatus.CONFLICT,
          'MASTER_MODE_NO_MODEL',
          '시연 모델을 먼저 올려 주세요',
        );
      const [job] = source.currentAnalysisJobId
        ? await tx
            .select({ status: analysisJobs.status })
            .from(analysisJobs)
            .where(eq(analysisJobs.id, source.currentAnalysisJobId))
        : [];
      if (job?.status !== 'QUEUED' && job?.status !== 'RUNNING')
        await enqueueAnalysis(
          tx,
          {
            id: source.id,
            storageKey: source.storageKey,
            unit: 'MM',
            uploadKey: source.uploadKey,
          },
          'UPLOAD',
        );
      return this.view(tx);
    });
  }

  private measure(bytes: Buffer) {
    let parsed;
    try {
      parsed = parseStl(bytes);
    } catch (error) {
      if (error instanceof StlParseError)
        throw new ApiError(
          HttpStatus.UNPROCESSABLE_ENTITY,
          'FILE_INVALID',
          error.message,
        );
      throw error;
    }
    const longest = Math.max(parsed.bboxMm.x, parsed.bboxMm.y, parsed.bboxMm.z);
    if (longest < DEMO_SIZE_RANGE.min || longest > DEMO_SIZE_RANGE.max)
      throw new ApiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'FILE_INVALID',
        `가장 긴 변이 ${DEMO_SIZE_RANGE.min}~${DEMO_SIZE_RANGE.max}mm인 mm 단위 STL만 쓸 수 있습니다`,
        { longestMm: longest },
      );
    const summary: DemoMesh = {
      bboxMm: parsed.bboxMm,
      volumeMm3: parsed.volumeMm3,
      triangleCount: parsed.triangleCount,
      components: parsed.components,
    };
    return { parsed, summary };
  }

  /** 설정 행을 잠근다(없으면 기본값으로 만든다) */
  private async locked(tx: Tx) {
    await tx.insert(masterModeSettings).values({ id: 1 }).onConflictDoNothing();
    const [row] = await tx
      .select()
      .from(masterModeSettings)
      .where(eq(masterModeSettings.id, 1))
      .for('update');
    if (!row) throw new Error('시연 설정 행을 찾을 수 없습니다');
    return row;
  }

  private async save(
    tx: Tx,
    user: AuthUser,
    values: Partial<typeof masterModeSettings.$inferInsert>,
  ) {
    await tx
      .update(masterModeSettings)
      .set({ ...values, updatedBy: user.id, updatedAt: sql`now()` })
      .where(eq(masterModeSettings.id, 1));
  }
}
