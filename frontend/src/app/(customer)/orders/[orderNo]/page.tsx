import type { Metadata } from 'next';
import { SampleOrderPreview } from '@/features/order-timeline/components/sample-order-preview';

export const metadata: Metadata = { title: '주문 상세' };

// 07 주문 상세 · 상태 추적 · 취소 (F3-02, F3-03, F3-05)
// 상태 타임라인·이력 표(S15P31D110-49)는 샘플 주문번호(ORD-SAMPLE-…)에서만 보인다. 실제 주문에 잇는 것은 S15P31D110-58
export default function OrderPage() {
  return (
    <SampleOrderPreview audience="customer">
      <h1>주문 상세</h1>
    </SampleOrderPreview>
  );
}
