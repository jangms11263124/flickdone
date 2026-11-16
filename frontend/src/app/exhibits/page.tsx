import type { Metadata } from 'next';
import Image from 'next/image';
import { buttonVariants } from '@/components/ui/button';
import { ExhibitGuide } from '@/features/exhibits/components/exhibit-guide';
import { MuseumCollection } from '@/features/exhibits/components/museum-collection';

export const metadata: Metadata = {
  title: '촉각 미술관',
  description:
    '원화와 촉각 모델을 함께 감상하고, 마음에 드는 작품의 제작 견적을 받아보세요.',
};

// 작품 번호 음성 안내 (S15P31D110-313). 로그인 없이 누구나 쓰는 단독 화면이라 고객 헤더 묶음 밖에 둔다
export default function ExhibitsPage() {
  return (
    <main
      id="main-content"
      className="mx-auto w-full max-w-content flex-1 px-4 md:px-8"
    >
      <section
        aria-labelledby="museum-title"
        className="grid items-center gap-10 border-b border-border py-12 md:grid-cols-2 md:py-20"
      >
        <div className="grid justify-items-start gap-6">
          <p className="text-caption tracking-widest text-muted-foreground">
            ART, BEYOND SIGHT
          </p>
          <h1
            id="museum-title"
            className="text-display font-bold leading-tight tracking-tight"
          >
            손끝으로
            <br />
            만나는 명화
          </h1>
          <p className="text-body leading-relaxed text-muted-foreground">
            눈으로 보던 예술을, 손끝의 감각으로.
            <br />
            원화의 색과 촉각 모델의 높낮이를 살펴보며
            <br />
            그림 속 새로운 풍경을 만나보세요.
          </p>
          <a
            href="#collection"
            className={buttonVariants({ variant: 'primary' })}
          >
            작품 둘러보기
          </a>
        </div>
        <figure className="grid gap-3">
          <div className="relative aspect-[3/2] overflow-hidden rounded-stage bg-stage">
            <Image
              src="/museum/tactile-concept.png"
              alt="소용돌이치는 밤하늘을 부조로 표현한 표면을 손으로 감상하는 촉각 미술 콘셉트"
              fill
              sizes="(max-width: 768px) 100vw, 50vw"
              preload
              className="object-cover"
            />
          </div>
          <figcaption className="text-caption text-muted-foreground">
            촉각 재현 콘셉트 이미지 · 실제 제작품과 다를 수 있어요.
          </figcaption>
        </figure>
      </section>
      <MuseumCollection />
      <section
        id="guide"
        aria-label="작품 번호 안내"
        className="scroll-mt-8 border-t border-border"
      >
        <div className="mx-auto max-w-3xl">
          <ExhibitGuide embedded />
        </div>
      </section>
      <div className="grid gap-4 border-t border-border py-10 sm:grid-cols-2">
        <section
          aria-labelledby="about-title"
          className="grid content-start gap-3"
        >
          <h2 id="about-title" className="text-title font-bold">
            같은 그림, 새로운 감각
          </h2>
          <p className="text-label leading-relaxed text-muted-foreground">
            원화로 전체 구성을 살펴보고, 3D 촉각 모델을 돌려보며 표면의 높낮이를
            감상해보세요. 제작 가능한 작품은 기본 조건으로 견적을 받을 수
            있어요.
          </p>
        </section>
        <section
          aria-labelledby="accessibility-title"
          className="grid content-start gap-3"
        >
          <h2 id="accessibility-title" className="text-title font-bold">
            편안한 감상을 위한 안내
          </h2>
          <p className="text-label leading-relaxed text-muted-foreground">
            작품은 로그인 없이 감상할 수 있어요. 번호 입력과 음성 안내, 키보드
            탐색을 지원해요. 마이크를 지원하는 브라우저에서는 번호를 말해서 찾을
            수도 있어요.
          </p>
        </section>
      </div>
    </main>
  );
}
