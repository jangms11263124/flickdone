import type { Metadata } from 'next';
import { PageHeader } from '@/components/layout/page-header';

export const metadata: Metadata = { title: '재질 · 후공정' };

// 11 재질 · 후공정 마스터 (F4-02)
export default function MastersPage() {
  return <PageHeader title="재질 · 후공정" />;
}
