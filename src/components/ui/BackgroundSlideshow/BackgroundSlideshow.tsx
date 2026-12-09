'use client';

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { DAILY_SLIDE_COUNT, localDayKey, pickDailySlides } from '@/utils/dailySlideSubset';
import styles from './BackgroundSlideshow.module.css';

export type BackgroundSlideshowTransition =
  | 'fade'
  | 'slideUp'
  | 'slideDown'
  | 'slideLeft'
  | 'slideRight';

export interface BackgroundSlideshowProps {
  /** Image URLs (e.g. from generated constants or any string array). */
  slides: readonly string[];
  /** Milliseconds between slide changes (default 60000 = 1 min). */
  intervalMs?: number;
  /** Transition duration in ms (default 2500). */
  transitionDurationMs?: number;
  /** Transition type (default 'fade'). */
  transition?: BackgroundSlideshowTransition;
  /** Optional class name for the outer wrapper. */
  className?: string;
  /** Optional class for fallback when slides.length === 0 (e.g. theme background). */
  fallbackClassName?: string;
  /**
   * When set, show only a daily subset of `slides`: a deterministic shuffle seeded by this key and
   * the TV's local date, so each screen gets its own selection that changes every day.
   */
  dailyRotationKey?: string;
  /** Slides per day when `dailyRotationKey` is set (default DAILY_SLIDE_COUNT). */
  dailySlideCount?: number;
}

const DEFAULT_INTERVAL_MS = 60000;
const DEFAULT_DURATION_MS = 2500;
const DAY_KEY_POLL_MS = 60_000;

function subscribeToDayKey(onChange: () => void): () => void {
  const timer = setInterval(onChange, DAY_KEY_POLL_MS);
  return () => clearInterval(timer);
}
const readDayKey = (): string => localDayKey(new Date());
/** Server render has no TV clock: render the fallback, then pick on the client. */
const readServerDayKey = (): null => null;

/**
 * Reusable full-bleed background slideshow. Pass any array of image URLs (e.g. from
 * CONFERENCE_BACKGROUND_SLIDES or JULIES_BACKGROUND_SLIDES). Handles empty list with
 * optional fallback. Transitions: fade, slideUp, slideDown, slideLeft, slideRight.
 */
export const BackgroundSlideshow = ({
  slides,
  intervalMs = DEFAULT_INTERVAL_MS,
  transitionDurationMs = DEFAULT_DURATION_MS,
  transition = 'fade',
  className = '',
  fallbackClassName,
  dailyRotationKey,
  dailySlideCount = DAILY_SLIDE_COUNT,
}: BackgroundSlideshowProps) => {
  const dayKey = useSyncExternalStore<string | null>(subscribeToDayKey, readDayKey, readServerDayKey);
  const visibleSlides = useMemo<readonly string[]>(() => {
    if (dailyRotationKey === undefined) return slides;
    if (dayKey === null) return [];
    return pickDailySlides(slides, dailyRotationKey, dayKey, dailySlideCount);
  }, [slides, dailyRotationKey, dayKey, dailySlideCount]);
  const slideCount: number = visibleSlides.length;
  const [currentIndex, setCurrentIndex] = useState(0);

  useEffect(() => {
    if (slideCount === 0) return;
    const interval = setInterval(() => {
      setCurrentIndex((prev) => (prev + 1) % slideCount);
    }, intervalMs);
    return () => clearInterval(interval);
  }, [slideCount, intervalMs]);

  if (slideCount === 0) {
    return (
      <div
        className={fallbackClassName ?? styles.fallback}
        aria-hidden
        data-slideshow-fallback
      />
    );
  }

  return (
    <div
      className={`${styles.wrapper} ${className}`.trim()}
      aria-hidden
      data-transition={transition}
      style={{ '--slideshow-duration': `${transitionDurationMs}ms` } as React.CSSProperties}
    >
      <div className={styles.slideshow}>
        {visibleSlides.map((src, index) => (
          <div
            key={src}
            className={`${styles.slide} ${index === currentIndex ? styles.active : ''}`}
            style={{ backgroundImage: `url(${src})` }}
          />
        ))}
      </div>
    </div>
  );
};
