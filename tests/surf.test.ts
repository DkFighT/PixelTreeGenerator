import { describe, expect, it } from 'vitest';
import { Surf, SURF_PARS } from '../src/render/surf';

/** Круглый остров посреди моря или пруд посреди суши. */
const round = (radius: number, island: boolean) => ({ half: 85, water: 0, heightAt: (x: number, z: number) => (radius - Math.hypot(x, z)) * 0.1 * (island ? 1 : -1) });

describe('прибой', () => {
  it('есть у моря, но не на пруду и не на суше', () => {
    const s = new Surf();
    s.chart(round(50, true));
    expect(s.open).toBeGreaterThan(0.9);
    s.chart(round(18, false));
    expect(s.open).toBe(0);
    s.set(1, 1);
    expect(s.heightAt(3, 4, 5, 1, 0)).toBe(0);
    s.chart({ ...round(50, true), water: null });
    expect(s.open).toBe(0);
  });

  it('волны невысокие, меняются со временем и не рвут поверхность', () => {
    const s = new Surf();
    s.chart(round(50, true));
    s.set(1, 1);
    let top = 0;
    let moved = 0;
    for (let i = 0; i < 400; i++) {
      const r = 45 + i * 0.3;
      const h = s.heightAt(r, 0, 10, 0.8, 0.6);
      top = Math.max(top, Math.abs(h));
      moved = Math.max(moved, Math.abs(h - s.heightAt(r, 0, 12, 0.8, 0.6)));
      expect(Math.abs(h - s.heightAt(r + 0.05, 0, 10, 0.8, 0.6))).toBeLessThan(0.08);
    }
    expect(top).toBeGreaterThan(0.1);
    expect(top).toBeLessThan(0.9);
    expect(moved).toBeGreaterThan(0.1);
  });

  it('гребни у берега идут к суше', () => {
    const s = new Surf();
    s.chart(round(50, true));
    s.set(1, 1);
    const peak = (time: number, from: number) => {
      let best = from;
      for (let r = from - 2.5; r < from + 2.5; r += 0.05) if (s.heightAt(r, 0, time, 0.8, 0.6) > s.heightAt(best, 0, time, 0.8, 0.6)) best = r;
      return best;
    };
    let at = 60;
    for (let r = 57; r < 69; r += 0.1) if (s.heightAt(r, 0, 10, 0.8, 0.6) > s.heightAt(at, 0, 10, 0.8, 0.6)) at = r;
    expect(peak(10.8, at)).toBeLessThan(at);
  });

  it('сила ноль выключает прибой', () => {
    const s = new Surf();
    s.chart(round(50, true));
    s.set(0, 2);
    expect(s.heightAt(60, 0, 3, 1, 0)).toBe(0);
    expect(SURF_PARS).toContain('uSurf');
  });
});
