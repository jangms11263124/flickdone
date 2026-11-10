import { describe, expect, it } from 'vitest';
import {
  changedOrderSettingFields,
  orderSettingToForm,
  validateOrderSettingForm,
} from './order-setting-form';

describe('결제 확인 후 자동 제작 대기 폼', () => {
  it('서버 값을 켜짐·꺼짐으로 보인다', () => {
    expect(orderSettingToForm({ auto_queue_on_paid: false })).toEqual({
      autoQueue: false,
    });
    expect(orderSettingToForm({ auto_queue_on_paid: true })).toEqual({
      autoQueue: true,
    });
  });

  it('바꾼 값을 서버 형식으로 보낸다. 켜짐·꺼짐 둘 다 올바른 값이라 늘 통과한다', () => {
    expect(
      validateOrderSettingForm(
        { autoQueue: true },
        { auto_queue_on_paid: false },
      ),
    ).toEqual({ ok: true, value: { auto_queue_on_paid: true } });
    expect(
      validateOrderSettingForm(
        { autoQueue: false },
        { auto_queue_on_paid: true },
      ),
    ).toEqual({ ok: true, value: { auto_queue_on_paid: false } });
  });

  it('바뀐 칸을 알려 준다', () => {
    expect(
      changedOrderSettingFields({ autoQueue: false }, { autoQueue: false }),
    ).toEqual([]);
    expect(
      changedOrderSettingFields({ autoQueue: true }, { autoQueue: false }),
    ).toEqual(['autoQueue']);
  });
});
