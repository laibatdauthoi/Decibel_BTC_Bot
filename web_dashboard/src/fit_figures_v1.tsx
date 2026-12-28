import { useEffect, useLayoutEffect } from 'react';

/** Never smaller than this part of the normal size. */
const SMALLEST_SCALE_V1 = 0.5;
/** Boxes that must not overflow, and the figures in them that shrink together. */
const FITTED_V1: readonly (readonly [box: string, figures: string | null, wraps?: true])[] = [
  ['.inventory-strip', 'strong'],
  ['.market-copy', 'strong, b'],
  ['.runtime-status-grid b', null],
  ['.overview-progress-cell', null],
  ['.overview-notice', null, true],
  ['.summary-list > div', 'strong'],
  ['.inline-session-summary > *', 'b'],
  ['.settings-form input', null],
];
const LastFit = new WeakMap<Element, string>();

/** The scale that makes `width` fit; `measure` gives the overflowing width at a scale. */
export function findFigureScaleV1(width: number, measure: (scale: number) => number): number {
  let scale = 1;
  // Padding does not shrink with the text, so one step is rarely enough.
  for (let step = 0; step < 6; step++) {
    const needed = measure(scale);
    if (needed <= width || scale === SMALLEST_SCALE_V1) break;
    scale = Math.max(SMALLEST_SCALE_V1, Math.min(scale - 0.02, (scale * width) / needed));
  }
  return scale;
}

function fitFigures(): void {
  const view = `${window.innerWidth}|${window.innerHeight}|${document.fonts.status}`;
  for (const [selector, inner, wraps] of FITTED_V1)
    for (const box of document.querySelectorAll<HTMLElement>(selector)) {
      if (box.clientWidth === 0) continue;
      const text = box instanceof HTMLInputElement ? box.value : (box.textContent ?? '');
      // Changing digits keep their width, so a live figure is measured again only when it grows.
      const key = `${view}|${box.clientWidth}|${text.replace(/\d/g, '0')}`;
      if (LastFit.get(box) === key) continue;
      const figures = inner === null ? [box] : [...box.querySelectorAll<HTMLElement>(inner)];
      for (const figure of figures) figure.style.fontSize = '';
      const limit = wraps ? box.clientHeight : box.clientWidth;
      // Smaller text that wraps gets longer lines too: its height falls with the square.
      const measure = () => (wraps ? Math.sqrt(box.scrollHeight * limit) : box.scrollWidth);
      if (measure() > limit) {
        const sizes = figures.map((figure) => parseFloat(getComputedStyle(figure).fontSize));
        findFigureScaleV1(limit, (scale) => {
          if (scale < 1)
            figures.forEach((figure, index) => {
              figure.style.fontSize = `${sizes[index] * scale}px`;
            });
          return measure();
        });
      }
      LastFit.set(box, key);
    }
}

/** Shrinks figures that are too long for their place; checks on every render of its parent. */
export const FitFigures = () => {
  useLayoutEffect(fitFigures);
  useEffect(() => {
    window.addEventListener('resize', fitFigures);
    void document.fonts.ready.then(fitFigures);
    return () => window.removeEventListener('resize', fitFigures);
  }, []);
  return null;
};
