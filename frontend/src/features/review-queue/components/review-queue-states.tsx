import { Inbox, LoaderCircle, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';

export function ReviewLoading({ label }: { label: string }) {
  return (
    <div
      role="status"
      className="flex min-h-52 items-center justify-center gap-2 p-6 text-label text-muted-foreground"
    >
      <LoaderCircle aria-hidden="true" className="size-5 animate-spin" />
      {label}
    </div>
  );
}

export function ReviewLoadError({
  message,
  retry,
}: {
  message: string;
  retry: () => void;
}) {
  return (
    <div className="grid min-h-52 justify-items-center content-center gap-4 p-6 text-center">
      <p role="alert" className="flex items-center gap-2 text-body text-danger">
        <TriangleAlert className="size-5 shrink-0" aria-hidden="true" />
        {message}
      </p>
      <Button onClick={retry}>다시 불러오기</Button>
    </div>
  );
}

export function ReviewEmpty({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <div
      role="status"
      className="grid min-h-52 justify-items-center content-center gap-2 p-6 text-center"
    >
      <Inbox aria-hidden="true" className="mb-2 size-8 text-muted-foreground" />
      <p className="text-body font-semibold">{title}</p>
      <p className="text-label text-muted-foreground">{description}</p>
    </div>
  );
}
