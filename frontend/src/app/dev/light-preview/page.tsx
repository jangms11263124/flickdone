import { notFound } from 'next/navigation';
import { LightPreviewExample } from '@/features/model-viewer/components/light-preview-example';

export default function LightPreviewPage() {
  if (process.env.NODE_ENV !== 'development') notFound();
  return <LightPreviewExample />;
}
