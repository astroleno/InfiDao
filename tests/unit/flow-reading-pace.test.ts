import { StreamManualScroll, StreamScrollMotion } from '@/lib/flow-browser/stream-scroll-motion';

test.each([8, 16, 40])('a reread eases from 8 to 12 px/s over eight seconds at %i ms per frame', interval => {
  const motion = new StreamScrollMotion();
  expect(motion.pixelsPerSecond).toBe(12);
  motion.easeBackIn();
  expect(motion.pixelsPerSecond).toBe(8);
  let actual = 0, previous = 0;
  const speeds: number[] = [];
  for (let time = 0; time <= 8000; time += interval) {
    const top = motion.frame(actual, time, true, 1000);
    if (time) speeds.push((top - previous) * 1000 / interval);
    actual = Math.round(top);
    const remainder = motion.applied(actual);
    expect(actual + remainder).toBeCloseTo(top, 9);
    if (time === 4000) expect(motion.pixelsPerSecond).toBe(10);
    previous = top;
  }
  expect(speeds.every((speed, i) => speed >= (speeds[i - 1] ?? 8) && speed <= 12)).toBe(true);
  expect(motion.pixelsPerSecond).toBe(12);
  expect(previous).toBeCloseTo(80, 8);
  expect(motion.frame(actual, 8020, true, 1000)).toBeCloseTo(80.24, 8);
});

test('repeated rereads cannot compound, and time spent paused, blocked at the end or hidden does not count', () => {
  const motion = new StreamScrollMotion(50);
  motion.easeBackIn();
  motion.easeBackIn();
  motion.frame(50, 0, true, 50);
  motion.frame(50, 48, true, 50);
  expect(motion.frame(50, 10000, false, 1000)).toBe(50);
  expect(motion.frame(50, 20000, true, 1000)).toBe(50);
  expect(motion.pixelsPerSecond).toBe(8);
  expect(motion.frame(50, 30000, true, 1000)).toBeCloseTo(50.384, 4);
  expect(motion.pixelsPerSecond).toBeGreaterThan(8);
  motion.reset(47.25, 47);
  expect(motion.pixelsPerSecond).toBe(12);
  expect(motion.frame(47, 40000, true, 1000)).toBe(47.25);
});

test('reverse travel accumulates only within an input burst, without firing on jitter or forward motion', () => {
  const manual = new StreamManualScroll();
  const back = (top: number, time: number) => {
    manual.sample(top, time, 800);
    return manual.movedBack;
  };
  expect(back(500, 0)).toBe(false);
  expect(back(100, 16)).toBe(false);
  manual.input(100, 30);
  expect(back(260, 46)).toBe(false);
  expect(back(237, 62)).toBe(false);
  manual.input(237, 70);
  expect(back(215, 86)).toBe(false);
  expect(back(212, 102)).toBe(true);
  expect(back(211, 118)).toBe(false);
  expect(back(80, 2000)).toBe(false);
  manual.input(80, 2010);
  manual.reset();
  expect(back(0, 2020)).toBe(false);
  manual.input(10, 2030);
  expect(back(-120, 2046)).toBe(false);
});
