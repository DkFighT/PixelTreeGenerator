import { describe, expect, it } from 'vitest';
import { Pace } from '../src/render/pace';

const run = (p: Pace, gap: number, seconds: number) => {
  for (let t = 0; t < seconds * 1000; t += gap) p.tick(gap);
};

describe('подстройка под частоту кадров', () => {
  it('на быстрой машине ничего не упрощает', () => {
    const p = new Pace();
    run(p, 16.7, 30);
    expect(p.strain).toBe(0);
  });

  it('при 25 кадрах в секунду упрощает до предела за пару секунд', () => {
    const p = new Pace();
    run(p, 40, 4);
    expect(p.strain).toBe(1);
  });

  it('возвращает подробность, когда появился запас, но не мечется туда и обратно', () => {
    const p = new Pace();
    let last = 0;
    let turns = 0;
    // Полная подробность даёт 45 кадров, упрощённая 60.
    for (let t = 0; t < 120000; ) {
      const gap = p.strain > 0 ? 16.7 : 22;
      p.tick(gap);
      t += gap;
      if (p.strain !== last) turns++;
      last = p.strain;
    }
    expect(turns).toBeGreaterThan(1);
    expect(turns).toBeLessThan(16);
  });

  it('не принимает свёрнутую вкладку за медленную видеокарту', () => {
    const p = new Pace();
    for (let i = 0; i < 50; i++) p.tick(1000);
    expect(p.strain).toBe(0);
  });
});
