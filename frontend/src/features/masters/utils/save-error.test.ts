import { describe, expect, it } from 'vitest';
import { ApiError, NETWORK_ERROR } from '@/lib/api';
import {
  classifySaveError,
  mapServerIssues,
  MATERIAL_SERVER_FIELDS,
} from './save-error';

const fail = (status: number, code: string, details = {}) =>
  new ApiError(status, code, code, details);

describe('저장 실패 분류', () => {
  it('상태·코드로 충돌·권한·로그인·네트워크를 가른다', () => {
    expect(classifySaveError(fail(409, 'POLICY_VERSION_CONFLICT'))).toEqual({
      kind: 'conflict',
    });
    expect(classifySaveError(fail(403, 'FORBIDDEN'))).toEqual({
      kind: 'forbidden',
    });
    expect(classifySaveError(fail(401, 'UNAUTHORIZED'))).toEqual({
      kind: 'login',
    });
    expect(classifySaveError(fail(0, NETWORK_ERROR))).toEqual({
      kind: 'network',
    });
  });

  it('400 VALIDATION_FAILED는 필드별 사유를 꺼내고 형식이 이상한 항목은 버린다', () => {
    const error = fail(400, 'VALIDATION_FAILED', {
      fields: [
        {
          path: 'materials.STD_GREY.finishesAllowed',
          reason: '필수 후공정 빠짐',
        },
        { path: 3, reason: '잘못된 항목' },
        null,
        { path: 'materials', reason: '활성 재질이 1개 이상 필요' },
      ],
    });
    expect(classifySaveError(error)).toEqual({
      kind: 'validation',
      issues: [
        {
          path: 'materials.STD_GREY.finishesAllowed',
          reason: '필수 후공정 빠짐',
        },
        { path: 'materials', reason: '활성 재질이 1개 이상 필요' },
      ],
    });
    expect(classifySaveError(fail(400, 'VALIDATION_FAILED'))).toEqual({
      kind: 'validation',
      issues: [],
    });
  });

  it('그 밖의 오류는 unknown이다', () => {
    expect(classifySaveError(fail(500, 'INTERNAL_ERROR'))).toEqual({
      kind: 'unknown',
    });
    expect(classifySaveError(new Error('boom'))).toEqual({ kind: 'unknown' });
  });
});

describe('서버 오류를 입력 칸에 연결', () => {
  const map = (path: string, reason = '사유') =>
    mapServerIssues(
      [{ path, reason }],
      'materials',
      'STD_GREY',
      MATERIAL_SERVER_FIELDS,
    );

  it('저장 시 규칙 오류(코드 경로)와 본문 형식 오류(순번 경로) 모두 칸에 붙인다', () => {
    expect(map('materials.STD_GREY.finishesAllowed').fields).toEqual({
      finishesAllowed: '사유',
    });
    expect(map('materials.0.secPerLayer').fields).toEqual({ layers: '사유' });
    expect(map('materials.0.secPerLayer.0.1').fields).toEqual({
      layers: '사유',
    });
  });

  it('다른 항목·모르는 필드·전체 규칙은 칸에 붙이지 않고 따로 모은다', () => {
    expect(map('materials.FLEX.finishesAllowed', '다른 재질').general).toEqual([
      '다른 재질',
    ]);
    expect(map('materials.0.unknown', '모르는 칸').general).toEqual([
      '모르는 칸',
    ]);
    expect(map('materials', '활성 재질이 1개 이상 필요')).toEqual({
      fields: {},
      general: ['활성 재질이 1개 이상 필요'],
    });
    expect(map('finishes.BASIC.active', '후공정 오류').fields).toEqual({});
  });

  it('같은 칸의 오류는 첫 번째만 쓰고 같은 사유는 한 번만 모은다', () => {
    const mapped = mapServerIssues(
      [
        { path: 'materials.0.name', reason: '첫째' },
        { path: 'materials.0.name', reason: '둘째' },
        { path: 'materials', reason: '전체' },
        { path: 'settings.PRICING', reason: '전체' },
      ],
      'materials',
      'STD_GREY',
      MATERIAL_SERVER_FIELDS,
    );
    expect(mapped.fields).toEqual({ name: '첫째' });
    expect(mapped.general).toEqual(['둘째', '전체']);
  });
});
