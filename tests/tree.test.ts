import { describe, expect, it } from 'vitest';
import { buildFoliage, buildWood } from '../src/tree/mesh';
import { mixTrees } from '../src/tree/mixTrees';
import { completeTree, DEFAULT_TREE, PRESETS } from '../src/tree/params';
import { growTree, Kind, sampleStem } from '../src/tree/skeleton';
import { TREE_GROUPS } from '../src/ui/schema';
import { readPath } from '../src/ui/controls';
import { finite } from './helpers';

describe('генератор', () => {
  it('одинаков при одинаковом зерне и разный при другом', () => {
    const a = buildWood(growTree(DEFAULT_TREE), 0).position;
    expect(buildWood(growTree(DEFAULT_TREE), 0).position).toEqual(a);
    expect(buildWood(growTree({ ...DEFAULT_TREE, seed: 2 }), 0).position).not.toEqual(a);
  });

  it('корни не перетасовывают ветки', () => {
    const p = structuredClone(DEFAULT_TREE);
    p.roots.count = 12;
    const branches = (t: typeof p) => growTree(t).stems.filter((s) => s.kind === Kind.Branch).map((s) => [...s.pos]);
    expect(branches(p)).toEqual(branches(DEFAULT_TREE));
  });

  it('ветер непрерывен: ветка в основании движется вместе с родителем', () => {
    const { stems } = growTree(DEFAULT_TREE);
    const parents = stems.filter((s) => s.kind === Kind.Branch && s.level === 1);
    for (const child of stems.filter((s) => s.kind === Kind.Branch && s.level === 2).slice(0, 60)) {
      let best = Infinity;
      let diff = Infinity;
      for (const s of parents) {
        for (let t = 0; t <= 1; t += 0.005) {
          const at = sampleStem(s, t);
          const d = Math.hypot(at.p[0] - child.pos[0], at.p[1] - child.pos[1], at.p[2] - child.pos[2]);
          if (d < best) {
            best = d;
            diff = Math.abs(at.w[0] - child.wind[0]) + Math.abs(at.w[1] - child.wind[1]) + child.wind[2];
          }
        }
      }
      expect(diff).toBeLessThan(0.05);
    }
  });

  it('выдерживает крайние положения всех ползунков', () => {
    for (const pick of ['min', 'max'] as const) {
      const p = structuredClone(DEFAULT_TREE);
      for (const f of TREE_GROUPS.flatMap((g) => g.fields)) {
        if (f.kind !== 'range') continue;
        const [group, key] = f.path.split('.');
        (p as unknown as Record<string, Record<string, number>>)[group][key] = f[pick];
      }
      const g = growTree(p);
      expect(finite(buildWood(g, 0)) && finite(buildFoliage(g, 0))).toBe(true);
    }
  });

  it('у каждого ползунка есть поле, а значения заготовок внутри границ', () => {
    for (const p of PRESETS) {
      for (const f of TREE_GROUPS.flatMap((g) => g.fields)) {
        const v = readPath(p, f.path);
        expect(v, f.path).toBeDefined();
        if (f.kind === 'range') {
          expect(v as number, `${p.name} ${f.path}`).toBeGreaterThanOrEqual(f.min);
          expect(v as number, `${p.name} ${f.path}`).toBeLessThanOrEqual(f.max);
        }
      }
    }
  });

  it('случайные смеси дают рабочие деревья', () => {
    for (let s = 0; s < 25; s++) {
      const g = growTree(mixTrees(s * 7919, TREE_GROUPS));
      expect(finite(buildWood(g, 1)) && finite(buildFoliage(g, 1))).toBe(true);
    }
  });

  it('отбрасывает мусор во внешних данных', () => {
    const p = completeTree({ seed: 'x', trunk: { height: NaN, radius: 0.7 }, evil: 1, leaves: null });
    expect(p.seed).toBe(DEFAULT_TREE.seed);
    expect(p.trunk.height).toBe(DEFAULT_TREE.trunk.height);
    expect(p.trunk.radius).toBe(0.7);
    expect('evil' in p).toBe(false);
  });
});
