import { Vector4 } from 'three';
import { describe, expect, it } from 'vitest';
import { blendClimate, computeClimate, leafFate, WEATHER, type WeatherType } from '../src/render/climate';
import { completeTree, PRESETS } from '../src/tree/params';

const at = (month: number, type: WeatherType = 'clear', power = 1) => computeClimate({ month, leafFall: 1 }, { type, power });

describe('сезоны', () => {
  it('четыре времени года различаются как надо', () => {
    expect(at(6.5)).toMatchObject({ autumn: 0, keep: 1, spring: 0, snow: 0 });
    expect(at(4.4)).toMatchObject({ keep: 1, spring: 1, snow: 0, autumn: 0 });
    expect(at(9.6).autumn).toBe(1);
    expect(at(9.6).leafRate).toBeGreaterThan(0.9);
    expect(at(0.5)).toMatchObject({ keep: 0, snow: 1, leafRate: 0 });
  });
  it('год замыкается: конец декабря совпадает с началом января', () => expect(at(12)).toEqual(at(0)));
  it('нет скачков между соседними днями', () => {
    for (let m = 0; m < 12; m += 0.05) {
      const [a, b] = [at(m), at(m + 0.05)];
      for (const k of ['autumn', 'keep', 'spring', 'snow'] as const) expect(Math.abs(a[k] - b[k]), `${k} ${m}`).toBeLessThan(0.12);
    }
  });
  it('погода любой силы остаётся в границах', () => {
    for (const [type] of WEATHER) for (const p of [0.1, 1, 1.5]) {
      const c = at(6.5, type, p);
      expect(Object.values(c).every(Number.isFinite)).toBe(true);
      expect(c.snow).toBeLessThanOrEqual(1);
      expect(c.wet).toBeLessThanOrEqual(1);
    }
    expect(at(6.5, 'storm').thunder).toBeGreaterThan(0);
    expect(at(6.5, 'blizzard').snow).toBe(1);
  });
  it('плавный переход приходит точно в цель', () => {
    let c = at(6.5);
    for (let i = 0; i < 400; i++) c = blendClimate(c, at(0.5, 'storm'), 0.1);
    expect(c).toEqual(at(0.5, 'storm'));
  });
});

describe('листва', () => {
  const phases = Array.from({ length: 2000 }, (_, i) => (i / 2000) * 6.283);
  const gone = (season: Vector4, fall: number) => phases.filter((p) => leafFate(p, season, { fall, bloom: 0.2 }).gone).length / phases.length;
  it('летом на месте, зимой опадает, а хвоя не облетает', () => {
    expect(gone(new Vector4(0, 1, 0, 0), 1)).toBe(0);
    expect(gone(new Vector4(1, 0, 0, 1), 1)).toBeGreaterThan(0.99);
    expect(gone(new Vector4(1, 0, 0, 1), 0)).toBe(0);
    expect(gone(new Vector4(1, 0.5, 0, 0), 1)).toBeCloseTo(0.5, 1);
  });
  it('старые сохранённые ели и пальмы считаются вечнозелёными', () => {
    expect(completeTree({ leaves: { type: 'needle' } }).leaves.fall).toBe(0);
    expect(completeTree({ leaves: { type: 'needle', fall: 1 } }).leaves.fall).toBe(1);
    expect(completeTree({ leaves: { type: 'oak' } }).leaves.fall).toBe(1);
    expect(PRESETS.filter((p) => p.leaves.fall === 0).map((p) => p.name)).toEqual(['Ель', 'Сосна', 'Пальма', 'Джунгли']);
  });
});
