import { redirect } from 'next/navigation';

// 별도 첫 화면이 없어 견적 시작 화면(02)으로 보낸다 (docs/screens.md)
export default function Home() {
  redirect('/quote/new');
}
