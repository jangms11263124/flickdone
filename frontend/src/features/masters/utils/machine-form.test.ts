import { describe, expect, it } from 'vitest';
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
});
