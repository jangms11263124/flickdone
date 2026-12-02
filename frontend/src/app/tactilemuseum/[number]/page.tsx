import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { MuseumGuide } from '@/features/exhibits/components/museum-guide';
import { parseTypedNumber } from '@/features/exhibits/utils/exhibit-number';

export const metadata: Metadata = { title: '작품 감상' };

export default async function MuseumArtworkPage({
  params,
}: PageProps<'/tactilemuseum/[number]'>) {
  const { number: segment } = await params;
  const number = parseTypedNumber(segment);
  if (number === null) notFound();
  return (
    <main
      id="main-content"
      className="mx-auto w-full max-w-3xl flex-1 px-4 py-6 md:px-8"
    >
      <Link
        href="/tactilemuseum#collection"
        className="inline-flex min-h-11 items-center rounded-field text-label text-primary hover:underline focus-visible:outline-2 focus-visible:outline-primary"
      >
        ← 작품 목록으로
      </Link>
      <MuseumGuide key={number} initialNumber={number} />
    </main>
  );
}
