'use client';

import { useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Image from 'next/image';
import Link from 'next/link';

import type { SceneResult } from './ChamberScene';
import styles from './StoryExperience.module.css';

const QUOTE_START = '/quote/new';

const SHOTS = [
  {
    title: '상상에서,\n실물까지.',
    copy: '한 방울의 레진에서 시작되는 새로운 가능성.\n오리누와 아이디어가 완성되는 순간을 만나보세요.',
    label: '시작',
    tag: 'INSIDE THE MAKING',
    p: 0,
  },
  {
    title: '더 가까이,\n가능성의 안으로.',
    copy: '차분하게 준비된 레진과 정밀한 움직임.\n새로운 형태를 만들기 위한 여정이 시작됩니다.',
    label: '준비',
    tag: 'A CLOSER PERSPECTIVE',
    p: 0.25,
  },
  {
    title: '한 층씩,\n더 선명하게.',
    copy: '플랫폼이 내려가면 제작의 여정이 시작됩니다.\n작은 디테일이 하나의 형태를 이룹니다.',
    label: '출력',
    tag: 'LAYER BY LAYER',
    p: 0.45,
  },
  {
    title: '설계가\n현실이 되는 순간.',
    copy: '곡면의 흐름부터 안쪽의 빈 공간까지.\n화면 속 형태를 실물로 만나보세요.',
    label: '완성',
    tag: 'MADE TO BE REAL',
    p: 0.66,
  },
  {
    title: '오롯이 남은,\n당신의 아이디어.',
    copy: '장비 너머에 있는 것은, 만들고 싶었던 형태.\n이제 결과물에 집중해 보세요.',
    label: '발견',
    tag: 'THE FORM REMAINS',
    p: 0.83,
  },
  {
    title: '다음 형태는,\n당신의 차례.',
    copy: '시제품, 제품 목업, 그리고 새로운 조형물.\n만들고 싶은 아이디어를 파일로 들려주세요.',
    label: '가능성',
    tag: 'YOUR NEXT POSSIBILITY',
    p: 1,
  },
];
const ChamberScene = dynamic(() => import('./ChamberScene'), { ssr: false });
const clamp = (n: number) => Math.max(0, Math.min(1, n));
const smooth = (n: number) => {
  n = clamp(n);
  return n * n * (3 - 2 * n);
};
const between = (p: number, a: number, b: number) => smooth((p - a) / (b - a));
const chapterAt = (p: number) =>
  p < 0.18 ? 0 : p < 0.36 ? 1 : p < 0.55 ? 2 : p < 0.74 ? 3 : p < 0.94 ? 4 : 5;

export function StoryExperience() {
  const section = useRef<HTMLElement>(null),
    stage = useRef<HTMLDivElement>(null),
    progress = useRef(0),
    meter = useRef<HTMLSpanElement>(null),
    percent = useRef<HTMLElement>(null);
  const [chapter, setChapter] = useState(0),
    [moving, setMoving] = useState(false),
    [sceneStatus, setSceneStatus] = useState<SceneResult | 'loading'>(
      'loading',
    );
  useEffect(() => {
    const update = () => {
      const el = section.current;
      if (!el) return;
      const p = clamp(
        -el.getBoundingClientRect().top /
          Math.max(
            1,
            el.offsetHeight -
              (stage.current?.offsetHeight ?? window.innerHeight),
          ),
      );
      progress.current = p;
      setChapter((old) => {
        const next = chapterAt(p);
        return old === next ? old : next;
      });
      const copyOpacity =
        p < 0.82
          ? 1
          : p < 0.94
            ? 1 - between(p, 0.82, 0.86)
            : between(p, 0.94, 0.97);
      setMoving((old) => {
        const next = copyOpacity < 0.05;
        return old === next ? old : next;
      });
      stage.current?.style.setProperty('--copy-opacity', String(copyOpacity));
      stage.current?.style.setProperty(
        '--device-opacity',
        String(1 - between(p, 0.73, 0.85)),
      );
      if (meter.current) meter.current.style.transform = `scaleX(${p})`;
      if (percent.current)
        percent.current.textContent = String(Math.round(p * 100)).padStart(
          2,
          '0',
        );
    };
    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, []);
  const go = (index: number) => {
    const el = section.current;
    if (!el) return;
    const top =
      el.getBoundingClientRect().top +
      scrollY +
      (el.offsetHeight - (stage.current?.offsetHeight ?? window.innerHeight)) *
        SHOTS[index].p;
    window.scrollTo({
      top,
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'instant'
        : 'smooth',
    });
  };
  const shot = SHOTS[chapter],
    finish = chapter === 5;
  return (
    <div className={styles.page}>
      <a className={styles.skip} href="#make">
        서비스 안내로 건너뛰기
      </a>
      <header className={styles.header}>
        <a href="#top" className={styles.wordmark} aria-label="flickdone 홈">
          flickdone
        </a>
        <nav aria-label="주 메뉴">
          <a href="#journey">출력의 여정</a>
          <a href="#make">제작 안내</a>
          <a href="#process">이용 방법</a>
          <Link href="/orders">내 주문·견적</Link>
          <Link href="/login">로그인</Link>
        </nav>
        <Link className={styles.quoteButton} href={QUOTE_START}>
          견적 시작하기 <span aria-hidden="true">↗</span>
        </Link>
      </header>
      <main id="top">
        <section
          ref={section}
          className={styles.journey}
          id="journey"
          aria-label="스크롤로 만나는 레진 출력의 여정"
        >
          <div ref={stage} className={styles.stage}>
            <ChamberScene progress={progress} onReady={setSceneStatus} />
            <div className={styles.cinemaShade} aria-hidden="true" />
            <div className={styles.overline}>
              <span>
                <i /> A NEW FORM OF POSSIBILITY
              </span>
              <span>FLICKDONE · RESIN STUDIO</span>
            </div>
            <div
              className={`${styles.story} ${finish ? styles.finish : ''}`}
              key={chapter}
              inert={moving}
              aria-hidden={moving || undefined}
            >
              <p className={styles.eyebrow}>
                <span>0{chapter + 1}</span> {shot.tag}
              </p>
              {chapter === 0 ? <h1>{shot.title}</h1> : <h2>{shot.title}</h2>}
              <p className={styles.description}>{shot.copy}</p>
              {chapter === 0 ? (
                <button className={styles.primary} onClick={() => go(1)}>
                  출력의 여정 살펴보기 <span>↓</span>
                </button>
              ) : chapter >= 4 ? (
                <Link className={styles.primary} href={QUOTE_START}>
                  내 아이디어로 시작하기 <span aria-hidden="true">↗</span>
                </Link>
              ) : (
                <div className={styles.micro}>
                  <span />{' '}
                  {chapter === 1
                    ? 'LIQUID RESIN'
                    : chapter === 2
                      ? 'PRECISION IN EVERY LAYER'
                      : 'YOUR DESIGN, MADE REAL'}
                </div>
              )}
            </div>
            {sceneStatus === 'loading' && (
              <div className={styles.loading}>
                <i /> 장면을 준비하고 있습니다
              </div>
            )}
            {sceneStatus === 'unsupported' && (
              <div className={styles.error} role="status">
                이 브라우저에서는 3D 장면을 표시할 수 없습니다.
              </div>
            )}
            {sceneStatus === 'failed' && (
              <div className={styles.error}>
                장면을 불러오지 못했습니다.
                <button onClick={() => location.reload()}>다시 불러오기</button>
              </div>
            )}
            <div className={styles.sceneCaption}>
              <span>0{chapter + 1} / 06</span>
              <span>{finish ? 'THE OBJECT' : 'THE PROCESS'}</span>
              <button onClick={() => go(0)} aria-label="처음부터 다시 보기">
                ↺
              </button>
            </div>
            <div className={styles.stageBottom}>
              <nav aria-label="장면 선택" className={styles.sceneNav}>
                {SHOTS.map((s, i) => (
                  <button
                    key={s.label}
                    aria-pressed={chapter === i}
                    className={chapter === i ? styles.current : ''}
                    onClick={() => go(i)}
                  >
                    <span>0{i + 1}</span>
                    <span>{s.label}</span>
                  </button>
                ))}
              </nav>
              <div className={styles.scrollNote}>
                <span>SCROLL TO EXPLORE</span>
                <b ref={percent}>00</b>
                <small>%</small>
              </div>
            </div>
            <div className={styles.progress}>
              <span ref={meter} />
            </div>
          </div>
        </section>
        <section id="make" className={styles.make}>
          <div className={styles.sectionIntro}>
            <p>DESIGNED BY YOU. MADE WITH FLICKDONE.</p>
            <h2>
              파일 속 가능성을,
              <br />
              <span>실물로 확인하세요.</span>
            </h2>
            <div>
              아이디어를 검증하는 시제품부터
              <br />
              새로운 형태를 탐색하는 조형물까지.
            </div>
          </div>
          <div className={styles.materialGrid}>
            <figure className={styles.objectCard}>
              <Image
                src="/landing/05-object.png"
                alt="곡면과 중앙의 빈 공간이 이어지는 무광 회색 조형물"
                width={1670}
                height={942}
                unoptimized
              />
              <figcaption>
                <span>01 / FORM STUDY</span>
                <span>CURVES. SPACE. POSSIBILITIES.</span>
              </figcaption>
            </figure>
            <div className={styles.detailList}>
              <article>
                <span>01</span>
                <div>
                  <h3>형태를 검증하는 시제품</h3>
                  <p>
                    화면에서 확인하기 어려운 곡면과 비율을 실물로 살펴보세요.
                  </p>
                </div>
              </article>
              <article>
                <span>02</span>
                <div>
                  <h3>용도에 맞춘 제작 조건</h3>
                  <p>원하는 재질과 수량, 후처리 요청을 함께 정리합니다.</p>
                </div>
              </article>
              <article>
                <span>03</span>
                <div>
                  <h3>파일 하나로 시작하는 과정</h3>
                  <p>
                    STL·OBJ 파일과 아이디어를 준비하면 제작 상담을 시작할 수
                    있습니다.
                  </p>
                </div>
              </article>
            </div>
          </div>
        </section>
        <section id="process" className={styles.process}>
          <div>
            <p className={styles.sectionTag}>A SIMPLE WAY TO MAKE</p>
            <h2>
              아이디어 다음의 단계,
              <br />
              <span>어렵지 않도록.</span>
            </h2>
          </div>
          <ol>
            <li>
              <span>01</span>
              <h3>파일 올리기</h3>
              <p>모델 파일과 사용 목적을 알려주세요.</p>
            </li>
            <li>
              <span>02</span>
              <h3>조건 확인하기</h3>
              <p>재질·수량·후처리 조건을 정리합니다.</p>
            </li>
            <li>
              <span>03</span>
              <h3>주문부터 완성까지</h3>
              <p>견적과 경고를 확인하고 주문 진행을 확인합니다.</p>
            </li>
          </ol>
        </section>
        <section className={styles.cta}>
          <p>LET&apos;S GIVE YOUR IDEA A FORM.</p>
          <h2>
            다음 출력물은,
            <br />
            당신의 아이디어.
          </h2>
          <Link className={styles.primary} href={QUOTE_START}>
            견적 시작하기 <span aria-hidden="true">↗</span>
          </Link>
        </section>
      </main>
      <footer className={styles.footer}>
        <a href="#top" className={styles.wordmark}>
          flickdone
        </a>
        <p>아이디어에서 실물까지.</p>
        <small>© 2026 ORINU</small>
      </footer>
    </div>
  );
}
