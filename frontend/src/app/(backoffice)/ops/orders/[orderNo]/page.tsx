import type { Metadata } from 'next';
import { Suspense } from 'react';
import { OpsOrderEntry } from '@/features/ops-orders/components/ops-order-entry';
import { SampleOrderPreview } from '@/features/order-timeline/components/sample-order-preview';

export const metadata: Metadata = { title: '주문 상세' };

// 상태 타임라인·이력 표(S15P31D110-49)는 샘플 주문번호(ORD-SAMPLE-…)에서만 보인다. 실제 주문에 잇는 것은 S15P31D110-65
export default function OpsOrderEntryPage() {
  return (
    <SampleOrderPreview audience="operator">
      <Suspense>
        <OpsOrderEntry />
      </Suspense>
    </SampleOrderPreview>
  );
}
