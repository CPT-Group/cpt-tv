/**
 * Daily background rotation. Each screen shows a different, random-looking subset of its images
 * every day. The pick is a pure function of (screen, day), so it needs no server state, is the same
 * on every reload within a day, and changes when the local date changes.
 *
 * No imports on purpose: scripts/test-daily-slide-subset.mjs runs this file directly under Node.
 */

/** How many images a screen shows per day (at one per minute, a full cycle is ~24 minutes). */
export const DAILY_SLIDE_COUNT = 24;

/** Local calendar day as `yyyy-mm-dd` (the TV's own clock and time zone). */
export function localDayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${String(date.getFullYear())}-${month}-${day}`;
}

/** 32-bit FNV-1a hash of a string. */
function hashSeed(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** mulberry32: small seeded PRNG returning floats in [0, 1). */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Up to `count` slides for `screenKey` on `dayKey`, in a shuffled order. Deterministic: the same
 * inputs always give the same list. Returns every slide (shuffled) when there are `count` or fewer.
 */
export function pickDailySlides<T>(slides: readonly T[], screenKey: string, dayKey: string, count: number): T[] {
  const shuffled = [...slides];
  const random = seededRandom(hashSeed(`${screenKey}|${dayKey}`));
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled.slice(0, Math.max(0, count));
}
