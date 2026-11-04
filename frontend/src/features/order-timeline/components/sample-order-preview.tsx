'use client';

import type { ReactNode } from 'react';
import { useParams } from 'next/navigation';
import { PageHeader } from '@/components/layout/page-header';
import type { StatusAudience } from '@/components/status/status-display';
import {
  isSampleOrderNo,
  sampleOrderTimelineSource,
} from '../api/sample-order-timeline';
import { OrderTimeline } from './order-timeline';

/**
 * 주문번호가 샘플(ORD-SAMPLE-…)이면 샘플 이력으로 그린 타임라인 화면을, 아니면 children(기존 화면)을 보인다.
 * 실제 주문의 화면은 그대로이고, 페이지(서버 컴포넌트)가 source 객체를 props로 넘길 수 없어 분기를 이 안에 둔다.
 * 실제 API를 잇는 58·65에서는 OrderTimeline에 실제 source를 직접 넘기고 이 컴포넌트는 지운다.
 */
export function SampleOrderPreview({
  audience,
  children,
}: {
  audience: StatusAudience;
  children: ReactNode;
}) {
  const { orderNo } = useParams<{ orderNo: string }>();
  if (!isSampleOrderNo(orderNo)) return children;
  const timeline = (
    <OrderTimeline
      orderNo={orderNo}
      audience={audience}
      source={sampleOrderTimelineSource}
    />
  );
  if (audience === 'operator') {
    return (
      <>
        <PageHeader title="주문 상세" meta="샘플 데이터" />
        <div className="grid gap-6 p-4 md:p-8">
          <h2 className="font-mono text-section font-bold">{orderNo}</h2>
          {timeline}
        </div>
      </>
    );
  }
  return (
    <div className="grid gap-6 py-6 md:py-8">
      <h1 className="text-page">주문 상세</h1>
      <p className="font-mono text-section font-bold">{orderNo}</p>
      {timeline}
    </div>
  );
}
