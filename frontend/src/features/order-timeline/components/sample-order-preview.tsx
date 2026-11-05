'use client';

import type { ReactNode } from 'react';
import { useParams } from 'next/navigation';
import { PageHeader } from '@/components/layout/page-header';
import {
  isSampleOrderNo,
  sampleOrderTimelineSource,
} from '../api/sample-order-timeline';
import { OrderTimeline } from './order-timeline';

/**
 * 운영자 주문 상세(10)에서 주문번호가 샘플(ORD-SAMPLE-…)이면 샘플 이력으로 그린 타임라인 화면을, 아니면 children(기존 화면)을 보인다.
 * 실제 주문의 화면은 그대로이고, 페이지(서버 컴포넌트)가 source 객체를 props로 넘길 수 없어 분기를 이 안에 둔다.
 * 실제 API를 잇는 S15P31D110-65에서는 OrderTimeline에 apiOrderTimelineSource를 넘기며 이 컴포넌트와 샘플 파일을 지운다.
 * 고객 주문 상세(07)는 S15P31D110-58에서 실제 API로 이어져 더 이상 쓰지 않는다.
 */
export function SampleOrderPreview({ children }: { children: ReactNode }) {
  const { orderNo } = useParams<{ orderNo: string }>();
  if (!isSampleOrderNo(orderNo)) return children;
  return (
    <>
      <PageHeader title="주문 상세" meta="샘플 데이터" />
      <div className="grid gap-6 p-4 md:p-8">
        <h2 className="font-mono text-section font-bold">{orderNo}</h2>
        <OrderTimeline
          orderNo={orderNo}
          audience="operator"
          source={sampleOrderTimelineSource}
        />
      </div>
    </>
  );
}
