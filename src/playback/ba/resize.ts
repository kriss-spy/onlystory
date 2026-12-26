/** Also relayout captions when the dialogue box changes the available space. */
export function observeBaResize(
  host: Element,
  resize: (bounds: DOMRectReadOnly) => void,
  dialogue?: Element | null,
) {
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(([entry]) => resize(entry.contentRect));
    observer.observe(host);
    if (dialogue) observer.observe(dialogue);
    return () => observer.disconnect();
  }
  const measure = () => resize(host.getBoundingClientRect());
  measure();
  window.addEventListener('resize', measure);
  return () => window.removeEventListener('resize', measure);
}
