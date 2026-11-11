import { notFound } from 'next/navigation';
import { OrientationExample } from '@/features/model-viewer/components/orientation-example';

export default function ModelOrientationPage() {
  if (process.env.NODE_ENV !== 'development') notFound();
  return <OrientationExample />;
}
