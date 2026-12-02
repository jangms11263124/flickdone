'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { PageHeader } from '@/components/layout/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { putToStorage } from '@/features/files/api/files-api';
import {
  completeAudio,
  requestAudioUpload,
  updateExhibit,
  type AdminExhibit,
} from '../api/exhibits-api';
import { useExhibitList } from '../hooks/use-exhibit-list';
import {
  audioFailure,
  audioFileProblem,
  saveFailure,
} from '../utils/exhibit-form';
import { ExhibitDialog } from './exhibit-dialog';

const COLUMNS = ['번호', '제목', '음성', '공개', '관리'];

type Notice = { tone: 'success' | 'error'; text: string };

/**
 * 작품 음성 안내 관리 (S15P31D110-313, docs/api.md 15장). 등록·고치기·숨기기와 MP3 올리기.
 * 접근 제어는 backoffice/(console) 레이아웃의 RequireAuth(OPERATOR · ADMIN)가 맡는다
 */
export function ExhibitAdmin() {
  const { state, reload } = useExhibitList();
  const [editing, setEditing] = useState<AdminExhibit | 'new' | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  // 한 번에 한 작품만 처리한다 (숨기기·음성 올리기)
  const [busyId, setBusyId] = useState<string | null>(null);
  const busy = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const uploadTarget = useRef<AdminExhibit | null>(null);

  const run = async (
    exhibit: AdminExhibit,
    work: () => Promise<string>,
    failure: (error: unknown) => string,
  ) => {
    if (busy.current) return;
    busy.current = true;
    setBusyId(exhibit.exhibitId);
    setNotice(null);
    try {
      setNotice({ tone: 'success', text: await work() });
    } catch (error) {
      setNotice({ tone: 'error', text: failure(error) });
    } finally {
      busy.current = false;
      setBusyId(null);
      reload();
    }
  };

  const toggleHidden = (exhibit: AdminExhibit) =>
    run(
      exhibit,
      async () => {
        await updateExhibit(exhibit.exhibitId, { hidden: !exhibit.hidden });
        return exhibit.hidden
          ? `${exhibit.number}번을 다시 보이게 했어요.`
          : `${exhibit.number}번을 숨겼어요. 방문자는 이 번호로 찾을 수 없어요.`;
      },
      (error) => saveFailure(error).message,
    );

  const upload = (exhibit: AdminExhibit, file: File) => {
    const problem = audioFileProblem(file);
    if (problem) {
      setNotice({ tone: 'error', text: problem });
      return;
    }
    return run(
      exhibit,
      async () => {
        const target = await requestAudioUpload(exhibit.exhibitId, file.size);
        await putToStorage(target, file);
        await completeAudio(exhibit.exhibitId, target.uploadKey);
        return `${exhibit.number}번 음성을 올렸어요.`;
      },
      audioFailure,
    );
  };

  return (
    <>
      <PageHeader
        title="작품 음성 안내"
        meta={
          state.status === 'ready' ? `작품 ${state.items.length}개` : undefined
        }
        actions={
          <Button
            variant="primary"
            onClick={() => {
              setNotice(null);
              setEditing('new');
            }}
          >
            작품 등록
          </Button>
        }
      />
      <div className="grid gap-6 p-4 md:p-8">
        <p className="text-label text-muted-foreground">
          방문자 화면은{' '}
          <Link href="/exhibits" className="underline underline-offset-4">
            작품 안내
          </Link>
          에서 열어 들어볼 수 있어요.
        </p>
        {notice?.tone === 'error' && (
          <p
            role="alert"
            className="rounded-field bg-danger-bg px-4 py-3 text-label text-danger"
          >
            {notice.text}
          </p>
        )}
        {notice?.tone === 'success' && (
          <output className="block rounded-field bg-success-bg px-4 py-3 text-label text-success">
            {notice.text}
          </output>
        )}
        <output className="block sr-only">
          {state.status === 'loading' ? '작품 목록을 불러오는 중이에요.' : ''}
        </output>
        {state.status === 'loading' && (
          <p className="py-10 text-center text-muted-foreground">
            작품 목록을 불러오는 중이에요.
          </p>
        )}
        {state.status === 'error' && (
          <div role="alert" className="grid justify-items-center gap-4 py-10">
            <p>작품 목록을 불러오지 못했어요.</p>
            <Button onClick={reload}>다시 시도</Button>
          </div>
        )}
        {state.status === 'ready' && state.items.length === 0 && (
          <p className="py-10 text-center">아직 등록한 작품이 없어요.</p>
        )}
        {state.status === 'ready' && state.items.length > 0 && (
          <div className="overflow-x-auto rounded-card border border-border bg-card">
            <table className="w-full text-left text-label whitespace-nowrap">
              <caption className="sr-only">작품 목록</caption>
              <thead className="border-b border-border bg-secondary text-muted-foreground">
                <tr>
                  {COLUMNS.map((label) => (
                    <th
                      key={label}
                      scope="col"
                      className="px-4 py-3 font-medium"
                    >
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {state.items.map((exhibit) => (
                  <tr key={exhibit.exhibitId} className="hover:bg-secondary">
                    <td className="px-4 py-4 tabular-nums">{exhibit.number}</td>
                    <th
                      scope="row"
                      title={exhibit.title}
                      className="max-w-xs truncate px-4 py-4 font-normal"
                    >
                      {exhibit.title}
                    </th>
                    <td className="px-4 py-4">
                      <Badge tone={exhibit.hasAudio ? 'success' : 'warning'}>
                        {exhibit.hasAudio ? '있음' : '없음'}
                      </Badge>
                    </td>
                    <td className="px-4 py-4">
                      <Badge tone={exhibit.hidden ? 'neutral' : 'info'}>
                        {exhibit.hidden ? '숨김' : '공개'}
                      </Badge>
                    </td>
                    <td className="px-4 py-2">
                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          aria-label={`${exhibit.number}번 음성 ${exhibit.hasAudio ? '바꾸기' : '올리기'}`}
                          loading={busyId === exhibit.exhibitId}
                          loadingText="처리 중"
                          disabled={busyId !== null}
                          onClick={() => {
                            uploadTarget.current = exhibit;
                            fileInput.current?.click();
                          }}
                        >
                          {exhibit.hasAudio ? '음성 바꾸기' : '음성 올리기'}
                        </Button>
                        <Button
                          size="sm"
                          variant="quiet"
                          aria-label={`${exhibit.number}번 고치기`}
                          disabled={busyId !== null}
                          onClick={() => {
                            setNotice(null);
                            setEditing(exhibit);
                          }}
                        >
                          고치기
                        </Button>
                        <Button
                          size="sm"
                          variant="quiet"
                          aria-label={`${exhibit.number}번 ${exhibit.hidden ? '다시 보이기' : '숨기기'}`}
                          disabled={busyId !== null}
                          onClick={() => void toggleHidden(exhibit)}
                        >
                          {exhibit.hidden ? '다시 보이기' : '숨기기'}
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <input
        ref={fileInput}
        type="file"
        accept="audio/mpeg,.mp3"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          const file = event.target.files?.[0];
          const target = uploadTarget.current;
          event.target.value = ''; // 같은 파일을 다시 골라도 onChange가 오게
          if (file && target) void upload(target, file);
        }}
      />
      {editing && (
        <ExhibitDialog
          exhibit={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(saved) => {
            setEditing(null);
            setNotice({
              tone: 'success',
              text:
                editing === 'new'
                  ? `${saved.number}번 작품을 등록했어요. 음성을 올려주세요.`
                  : `${saved.number}번 작품을 저장했어요.`,
            });
            reload();
          }}
        />
      )}
    </>
  );
}
