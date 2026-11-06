import { describe, expect, it } from 'vitest';
import type { Material } from '../api/masters-api';
import { samplePolicy } from '../test/sample-policy';
import {
  machineIssueField,
  machineToForm,
  machineToggleBlock,
  validateMachineForm,
} from './machine-form';

const machine = samplePolicy.machineProfiles[0];
describe('장비 입력과 정책 일관성', () => {
  it('기존 장비를 손실 없이 읽고 검증한다', () => {
    expect(
      validateMachineForm(machineToForm(machine), samplePolicy, machine),
    ).toEqual({ ok: true, value: machine });
  });
  it('추가는 코드를 정규화하고 중복을 거절한다', () => {
    expect(
      validateMachineForm(
        { ...machineToForm(machine), code: ' form4 ' },
        samplePolicy,
      ).ok,
    ).toBe(false);
    const result = validateMachineForm(
      { ...machineToForm(machine), code: ' new ' },
      samplePolicy,
    );
    expect(result.ok && result.value.code).toBe('NEW');
  });
  it.each([
    ['buildXMm', '0'],
    ['buildYMm', '1.5'],
    ['buildZMm', '2147483648'],
    ['setupSeconds', '-1'],
    ['hourlyRateKrw', '2147483648'],
    ['layerHeightsMm', '0.05, 0.050'],
    ['layerHeightsMm', '0.001'],
    ['layerHeightsMm', ''],
    ['layerHeightsMm', '10'],
    ['defaultLayerHeightMm', '0.2'],
  ])('%s=%s를 거절한다', (key, value) => {
    const result = validateMachineForm(
      { ...machineToForm(machine), [key]: value },
      samplePolicy,
      machine,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors).toHaveProperty(key);
  });
  it('0원·설정 시간 0초를 허용하고 비활성 장비 상태를 보존한다', () => {
    const result = validateMachineForm(
      { ...machineToForm(machine), setupSeconds: '0', hourlyRateKrw: '0' },
      samplePolicy,
      { ...machine, active: false },
    );
    expect(result.ok && result.value).toMatchObject({
      setupSeconds: 0,
      hourlyRateKrw: 0,
      active: false,
    });
  });
  it('기본 장비 비활성화는 대체 장비가 있어도 차단한다', () => {
    expect(
      machineToggleBlock(machine, {
        ...samplePolicy,
        machineProfiles: [machine, { ...machine, code: 'SECOND' }],
      }),
    ).toContain('기본 장비');
    expect(
      machineToggleBlock(
        { ...machine, code: 'SECOND' },
        {
          ...samplePolicy,
          machineProfiles: [machine, { ...machine, code: 'SECOND' }],
        },
      ),
    ).toBeNull();
  });
  it('다른 장비 오류를 현재 입력 칸에 붙이지 않는다', () => {
    expect(
      machineIssueField('machineProfile.layerHeightsMm.0', machine.code, true),
    ).toBe('layerHeightsMm');
    expect(machineIssueField('hourlyRateKrw', machine.code, false)).toBe(
      'hourlyRateKrw',
    );
    expect(
      machineIssueField(
        `machineProfiles.${machine.code}.defaultLayerHeightMm`,
        machine.code,
        false,
      ),
    ).toBe('defaultLayerHeightMm');
    expect(
      machineIssueField(
        'machineProfiles.OTHER.defaultLayerHeightMm',
        machine.code,
        false,
      ),
    ).toBeUndefined();
  });
  const unsupportedForm = {
    ...machineToForm(machine),
    layerHeightsMm: '0.2',
    defaultLayerHeightMm: '0.2',
  };
  it('기본 장비 두께와 겹치지 않는 활성 재질을 집계해 거절한다', () => {
    const materials = Array.from({ length: 7 }, (_, index) => ({
      ...samplePolicy.materials[0],
      code: index === 0 ? 'STD_GREY' : `MAT_${index}`,
      active: true,
    }));
    const result = validateMachineForm(
      unsupportedForm,
      { ...samplePolicy, materials },
      machine,
    );
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.errors.layerHeightsMm).toContain(
        'STD_GREY 외 6개 재질에서 고를 수 있는 두께가 없어져요',
      );
  });
  it('일부 활성 재질만 두께를 잃어도 저장을 거절한다', () => {
    const materials: Material[] = [
      {
        ...samplePolicy.materials[0],
        code: 'SUPPORTED',
        secPerLayer: { '0.20': 9 },
      },
      { ...samplePolicy.materials[0], code: 'UNSUPPORTED' },
    ];
    const result = validateMachineForm(
      unsupportedForm,
      { ...samplePolicy, materials },
      machine,
    );
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.errors.layerHeightsMm).toContain('UNSUPPORTED에서');
  });
  it('활성 재질마다 교집합이 있으면 서로 다른 두께여도 허용하고 비활성 재질은 제외한다', () => {
    const materials: Material[] = [
      { ...samplePolicy.materials[0], secPerLayer: { '0.05': 9 } },
      {
        ...samplePolicy.materials[0],
        code: 'SECOND',
        secPerLayer: { '0.10': 10 },
      },
      {
        ...samplePolicy.materials[0],
        code: 'INACTIVE',
        active: false,
        secPerLayer: { '0.20': 9 },
      },
    ];
    expect(
      validateMachineForm(
        machineToForm(machine),
        { ...samplePolicy, materials },
        machine,
      ).ok,
    ).toBe(true);
  });
  it('기본 장비가 아닌 장비 편집과 신규 추가에는 재질 교집합을 강제하지 않는다', () => {
    expect(
      validateMachineForm(unsupportedForm, samplePolicy, {
        ...machine,
        code: 'SECOND',
      }).ok,
    ).toBe(true);
    expect(
      validateMachineForm({ ...unsupportedForm, code: 'NEW' }, samplePolicy).ok,
    ).toBe(true);
  });
});
