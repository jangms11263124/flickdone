'use client';

import { useEffect, useRef } from 'react';
import { cn } from '@/lib/utils';
import {
  loaderParticles,
  loaderStageSeconds,
  particlePosition,
} from '../utils/loader-particles';

/** 허공의 별 입자가 정사면체 · 정육면체 · 구로 모인다. 진행 안내는 옆 문구가 맡는다. */
export function ShapeLoader({ className }: Readonly<{ className?: string }>) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;

    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0;
    let elapsed = 0;
    let lastTime = 0;
    let visible = true;
    let color = getComputedStyle(canvas).color;

    function draw() {
      if (!canvas || !context) return;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const pixelsWide = Math.round(width * ratio);
      const pixelsHigh = Math.round(height * ratio);
      if (canvas.width !== pixelsWide || canvas.height !== pixelsHigh) {
        canvas.width = pixelsWide;
        canvas.height = pixelsHigh;
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);
      context.fillStyle = color;
      context.shadowColor = color;
      const time = motion.matches ? loaderStageSeconds / 2 : elapsed;
      const angle = motion.matches ? 0.55 : time * 0.48 + 0.55;
      const float = motion.matches ? 0 : Math.sin(time * 2.1) * 0.035;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const scale = Math.min(width / 5.6, height / 3.8);
      const points = loaderParticles.map((particle) => {
        const [x, y, z] = particlePosition(particle, time);
        const rx = x * cos + z * sin;
        const rz = z * cos - x * sin;
        return {
          particle,
          x: rx,
          y: y * 0.96 - rz * 0.28 + float,
          z: rz * 0.96 + y * 0.28,
        };
      });
      points.sort((a, b) => a.z - b.z);
      for (const { particle, x, y, z } of points) {
        const perspective = 4 / (4 - z);
        context.globalAlpha =
          (0.55 + ((z + 1.8) / 3.6) * 0.4) * particle.brightness;
        context.shadowBlur = particle.glow ? 5 : 0;
        context.beginPath();
        context.arc(
          width / 2 + x * scale * perspective,
          height / 2 - y * scale * perspective,
          particle.size * perspective,
          0,
          Math.PI * 2,
        );
        context.fill();
      }
      context.globalAlpha = 1;
      context.shadowBlur = 0;
    }

    function tick(now: number) {
      if (lastTime) elapsed += Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;
      draw();
      frame = requestAnimationFrame(tick);
    }

    function restart() {
      cancelAnimationFrame(frame);
      lastTime = 0;
      draw();
      if (!motion.matches && !document.hidden && visible) {
        frame = requestAnimationFrame(tick);
      }
    }

    const resize = new ResizeObserver(restart);
    resize.observe(canvas);
    const intersection = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      restart();
    });
    intersection.observe(canvas);
    const theme = new MutationObserver(() => {
      color = getComputedStyle(canvas).color;
      draw();
    });
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'style'],
    });
    motion.addEventListener('change', restart);
    document.addEventListener('visibilitychange', restart);
    restart();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      intersection.disconnect();
      theme.disconnect();
      motion.removeEventListener('change', restart);
      document.removeEventListener('visibilitychange', restart);
    };
  }, []);

  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      data-shape-loader=""
      className={cn(
        'pointer-events-none h-44 w-64 max-w-full text-primary',
        className,
      )}
    />
  );
}
