import { OPTICAL_ENERGY, OpticalEnergy } from '@/lib/flow-browser/optical-energy';

const drive = (energy: OpticalEnergy, speed: number, from: number, until: number, step = 16) => {
  let top = 0;
  for (let time = from; time <= until; time += step) { top += speed * step / 1000; energy.sample(top, time, false); }
  return top;
};

test('the slow automatic reading drift keeps the glass at rest', () => {
  const energy = new OpticalEnergy();
  drive(energy, 12, 0, 3000);
  expect(energy.value).toBeLessThan(.02);
  expect(energy.dispersion).toBeCloseTo(OPTICAL_ENERGY.restDispersion, 1);
});

test('a flick lights the glass quickly and releases it over a long tail', () => {
  const energy = new OpticalEnergy();
  const top = drive(energy, 2400, 0, 160);
  expect(energy.value).toBeGreaterThan(.8);
  expect(energy.dispersion).toBeGreaterThan(OPTICAL_ENERGY.restDispersion);
  expect(energy.dispersion).toBeLessThanOrEqual(OPTICAL_ENERGY.peakDispersion);
  const lit = energy.value;
  energy.sample(top, 300, false);
  expect(energy.value).toBeLessThan(lit);
  expect(energy.value).toBeGreaterThan(.3);
  for (let time = 316; time <= 2400; time += 16) energy.sample(top, time, false);
  expect(energy.value).toBe(0);
  expect(energy.moving).toBe(false);
});

test('restored positions and long frame gaps do not read as speed', () => {
  const energy = new OpticalEnergy();
  energy.sample(0, 0, false);
  energy.sample(40_000, 16, false);
  expect(energy.value).toBe(0);
  energy.sample(40_400, 1016, false);
  expect(energy.value).toBeLessThan(.05);
});

test('reduced motion keeps the material still', () => {
  const energy = new OpticalEnergy();
  drive(energy, 2400, 0, 160);
  energy.sample(1000, 176, true);
  expect(energy.value).toBe(0);
  expect(energy.sheen).toBe(0);
});

test('only perceptible steps change the drawn level', () => {
  const energy = new OpticalEnergy();
  energy.sample(0, 0, false);
  const level = energy.level;
  energy.sample(.01, 16, false);
  expect(energy.level).toBe(level);
  drive(energy, 2400, 32, 96);
  expect(energy.level).toBeGreaterThan(level);
});

test('motion blur follows the lit level and vanishes at rest', () => {
  const energy = new OpticalEnergy();
  drive(energy, 12, 0, 1000);
  expect(energy.blur).toBe(0);
  drive(energy, 2400, 1016, 1200);
  expect(energy.blur).toBeGreaterThan(OPTICAL_ENERGY.maxBlurPx * .6);
  expect(energy.blur).toBeLessThanOrEqual(OPTICAL_ENERGY.maxBlurPx);
  energy.sample(5000, 1216, true);
  expect(energy.blur).toBe(0);
});

test('the fold clears its trail before the coloured afterglow, retaining full flick strength', () => {
  const energy = new OpticalEnergy();
  const top = drive(energy, 2400, 0, 480);
  expect(energy.blur).toBe(OPTICAL_ENERGY.maxBlurPx);
  expect(energy.dispersion).toBe(OPTICAL_ENERGY.peakDispersion);
  for (let time = 496; time <= 960; time += 16) energy.sample(top, time, false);
  const light = energy.level / OPTICAL_ENERGY.steps;
  expect(light).toBeGreaterThan(.3);
  expect(energy.blur).toBeLessThan(OPTICAL_ENERGY.maxBlurPx * light * .7);
  expect(energy.sheen).toBeGreaterThan(OPTICAL_ENERGY.restSheen);
  expect(energy.dispersion).toBeGreaterThan(OPTICAL_ENERGY.restDispersion);
});

test('a suspended reader returns without replaying flick energy or spending frames below a visible step', () => {
  const energy = new OpticalEnergy();
  const top = drive(energy, 2400, 0, 160);
  energy.sample(top + 800, 60_160, false);
  expect(energy.moving).toBe(false);
  expect(energy.blur).toBe(0);
  energy.sample(top + 840, 60_176, false);
  expect(energy.moving).toBe(true);
  for (let time = 60_192; time < 63_000; time += 16) {
    energy.sample(top + 840, time, false);
    expect(energy.moving).toBe(energy.level > 0);
  }
});

test('turning motion back on measures speed from the new baseline', () => {
  const energy = new OpticalEnergy();
  energy.sample(0, 0, true);
  energy.sample(90, 16, false);
  expect(energy.blur).toBe(0);
  expect(energy.dispersion).toBe(OPTICAL_ENERGY.restDispersion);
  energy.sample(180, 32, false);
  expect(energy.dispersion).toBeGreaterThan(OPTICAL_ENERGY.restDispersion);
});
