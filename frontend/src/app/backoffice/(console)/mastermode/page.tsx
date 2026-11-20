import type { Metadata } from 'next';
import { MasterModeAdmin } from '@/features/master-mode/components/master-mode-admin';

export const metadata: Metadata = { title: '마스터 모드' };

// 말로 만들기 마스터 모드 (관리자 전용, docs/api.md 14장 마스터 모드)
export default function MasterModePage() {
  return <MasterModeAdmin />;
}
