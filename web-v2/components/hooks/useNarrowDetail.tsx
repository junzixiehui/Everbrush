import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react';

export function useNarrowDetail(maxWidth: number, readyId?: string) {
  const detail = useRef<HTMLElement>(null);
  const [selection, setSelection] = useState<{ trigger: HTMLElement; id?: string; scrollTop: number; scroller: HTMLElement | null }>();
  function reveal(event: MouseEvent<HTMLElement>, id?: string) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    revealFrom(event.currentTarget, id);
  }
  function revealFrom(trigger: HTMLElement, id?: string) {
    if (!matchMedia(`(max-width: ${maxWidth}px)`).matches) return;
    const scroller = trigger.closest<HTMLElement>('[data-detail-scroll]');
    setSelection({ trigger, id, scroller, scrollTop: scroller?.scrollTop ?? window.scrollY });
  }
  useLayoutEffect(() => {
    if (!selection || (selection.id && readyId !== selection.id)) return;
    const heading = detail.current?.querySelector<HTMLElement>('h2[tabindex="-1"]');
    (heading ?? detail.current)?.focus({ preventScroll: true });
    detail.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }, [selection, readyId]);
  const back = selection && <button type="button" className="quiet narrow-detail-back"
    onClick={() => {
      selection.trigger.focus({ preventScroll: true });
      (selection.scroller ?? window).scrollTo({ top: selection.scrollTop, behavior: 'instant' });
      setSelection(undefined);
    }}>‹ 返回列表</button>;
  return { detail, reveal, revealFrom, back };
}
