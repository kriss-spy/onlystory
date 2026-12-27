import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { playMontage } from './montage';

const flash = {
  delay: 1,
  duration: 0.5,
  rate: 12,
  backgrounds: [{ name: 'one' }, { name: 'two' }],
  portraits: [],
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', globalThis);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('starts after a long delay, caps cycling at 8 Hz and stops at the source deadline', () => {
  const show = vi.fn();
  const playback = playMontage(flash, show);
  vi.advanceTimersByTime(999);
  expect(show.mock.calls).toEqual([[-1]]);
  vi.advanceTimersByTime(1);
  expect(show).toHaveBeenLastCalledWith(0);
  vi.advanceTimersByTime(499);
  expect(show.mock.calls).toEqual([[-1], [0], [1], [2], [3]]);
  vi.advanceTimersByTime(1);
  expect(show).toHaveBeenLastCalledWith(-1);
  playback.setReducedMotion(true);
  playback.setReducedMotion(false);
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(3000);
  expect(show).toHaveBeenCalledTimes(6);
});

it.each([0, 1])('never cycles a flash with %i static backgrounds', (count) => {
  const show = vi.fn();
  playMontage(
    { ...flash, backgrounds: flash.backgrounds.slice(0, count) },
    show,
  );
  vi.advanceTimersByTime(1000);
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(500);
  expect(show.mock.calls).toEqual([[-1], [0], [-1]]);
  expect(vi.getTimerCount()).toBe(0);
});

it('changes motion during the delay and portrait cycling without extending playback', () => {
  const show = vi.fn();
  const playback = playMontage(
    { ...flash, backgrounds: [], portraits: [[], []] },
    show,
  );
  vi.advanceTimersByTime(800);
  playback.setReducedMotion(true);
  vi.advanceTimersByTime(330);
  expect(show.mock.calls).toEqual([[-1], [0]]);
  expect(vi.getTimerCount()).toBe(1);
  playback.setReducedMotion(false);
  vi.advanceTimersByTime(125);
  expect(show).toHaveBeenLastCalledWith(1);
  playback.setReducedMotion(true);
  expect(show).toHaveBeenLastCalledWith(0);
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(245);
  expect(show).toHaveBeenLastCalledWith(-1);
  expect(vi.getTimerCount()).toBe(0);
});

it.each([250, 1250])(
  'cancels at %i ms and can restart without stale updates',
  (elapsed) => {
    const show = vi.fn();
    const playback = playMontage(flash, show);
    vi.advanceTimersByTime(elapsed);
    playback.stop();
    expect(vi.getTimerCount()).toBe(0);
    show.mockClear();
    playMontage(flash, show);
    vi.advanceTimersByTime(1000);
    expect(show.mock.calls).toEqual([[-1], [0]]);
    vi.advanceTimersByTime(500);
    expect(vi.getTimerCount()).toBe(0);
  },
);
