import { describe, expect, it } from 'vitest';
import { samplePolicy } from '../test/sample-policy';
import { finishToggleBlock, materialToggleBlock } from './toggle-block';

const { finishes, materials } = samplePolicy;
const [grey, flex] = materials;
const [basic, polish, paint] = finishes;

describe('재질 비활성화·활성화 차단', () => {
  it('마지막 활성 재질은 비활성화할 수 없고, 다른 활성 재질이 있으면 할 수 있다', () => {
    expect(materialToggleBlock(grey, materials, finishes)).toContain(
      '활성 재질이 1개 이상',
    );
    const twoActive = materials.map((m) => ({ ...m, active: true }));
    expect(materialToggleBlock(twoActive[0], twoActive, finishes)).toBeNull();
  });

  it('필수 후공정을 허용하지 않는 비활성 재질은 활성화할 수 없고 빠진 후공정 이름을 알려 준다', () => {
    // 필수 후공정: BASIC(기본 후처리). 비활성 재질은 이를 빼고도 저장할 수 있다
    const lacking = { ...flex, finishesAllowed: [] };
    const message = materialToggleBlock(lacking, materials, finishes);
    expect(message).toContain('필수 후공정(기본 후처리)');
    expect(message).toContain('편집에서 먼저 허용해주세요');
  });

  it('필수 후공정이 여럿 빠졌으면 모두 이름으로 알려 준다', () => {
    const twoRequired = finishes.map((f) =>
      f.code === 'POLISH' ? { ...f, required: true } : f,
    );
    const lacking = { ...flex, finishesAllowed: [] };
    expect(materialToggleBlock(lacking, materials, twoRequired)).toContain(
      '필수 후공정(기본 후처리, 연마)',
    );
  });

  it('필수 후공정을 모두 허용한 비활성 재질은 활성화할 수 있다', () => {
    expect(materialToggleBlock(flex, materials, finishes)).toBeNull();
  });

  it('필수 아닌 후공정이 빠진 것은 막지 않는다', () => {
    const noOptional = { ...flex, finishesAllowed: ['BASIC'] };
    expect(materialToggleBlock(noOptional, materials, finishes)).toBeNull();
  });
});

describe('후공정 비활성화 차단', () => {
  it('필수 후공정만 비활성화할 수 없다', () => {
    expect(finishToggleBlock(basic)).toBe(
      '필수 후공정은 비활성화할 수 없어요.',
    );
    expect(finishToggleBlock(polish)).toBeNull();
  });

  it('비활성 후공정은 다시 활성화할 수 있다', () => {
    expect(finishToggleBlock(paint)).toBeNull();
  });
});
