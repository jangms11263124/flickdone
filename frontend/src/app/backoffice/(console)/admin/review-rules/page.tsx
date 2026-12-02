import type { Metadata } from 'next';
import { ReviewRulesScreen } from '@/features/masters/components/review-rules-screen';

export const metadata: Metadata = { title: '검토 조건 · DFM 기준값' };

// 13 검토 조건 · DFM 기준값 (F4-06, P1)
export default function ReviewRulesPage() {
  return <ReviewRulesScreen />;
}
