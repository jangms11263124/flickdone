import { notFound } from 'next/navigation';
import { ViewerExample } from '@/features/model-viewer/components/viewer-example';

export default function ModelViewerExamplePage() {
  if (process.env.NODE_ENV !== 'development') notFound();
  return <ViewerExample />;
}
