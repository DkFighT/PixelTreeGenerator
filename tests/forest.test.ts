import { describe, expect, it } from 'vitest';
import { applyBiome, BIOMES } from '../src/forest/biomes';
import { plantFar, plantForest, plantRemote } from '../src/forest/planting';
import { Terrain } from '../src/forest/terrain';
import { completeForest, DEFAULT_FOREST, type ForestDoc } from '../src/forest/types';
import { analyzeSky } from '../src/render/environment';
import { PRESETS } from '../src/tree/params';

function doc(change: (d: ForestDoc) => void = () => {}): ForestDoc {
  const d = completeForest({ settings: DEFAULT_FOREST, species: PRESETS.slice(0, 3).map((p) => ({ key: p.name, name: p.name, params: p, weight: 1, scale: 1 })) });
  change(d);
  return d;
}
function grow(d: ForestDoc) {
  const t = new Terrain();
  t.generate(d.settings);
  t.advance(Infinity);
  t.shape(d.sculpt ? Float32Array.from(d.sculpt) : null);
  t.paint(null);
  return { t, trees: plantForest(d, t) };
}

describe('лес', () => {
  const base = doc();
  const { t, trees } = grow(base);

  it('сажает почти столько деревьев, сколько просили, на разных породах', () => {
    expect(trees.length).toBeGreaterThan(base.settings.plant.count * 0.7);
    expect(new Set(trees.map((x) => x.species)).size).toBe(3);
  });
  it('соблюдает расстояние, воду и уклон', () => {
    const gap = base.settings.plant.spacing;
    trees.forEach((a, i) => {
      expect(a.y).toBeGreaterThan(t.water!);
      for (const b of trees.slice(i + 1)) expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThanOrEqual(gap - 1e-6);
    });
  });
  it('повторяется при том же зерне', () => expect(grow(doc()).trees).toEqual(trees));
  it('ластик действует только на автоматическую посадку', () => {
    const d = doc((x) => {
      x.erased.push({ x: 0, z: 0, r: 30 });
      x.manual.push({ key: PRESETS[0].name, x: 5, z: 5, scale: 1, rot: 0 });
    });
    const after = grow(d).trees;
    expect(after.filter((a) => Math.hypot(a.x, a.z) < 30)).toHaveLength(1);
  });
  it('вместо стёртых деревьев не вырастают новые', () => {
    const after = grow(doc((x) => x.erased.push({ x: 0, z: 0, r: 30 }))).trees;
    expect(after).toEqual(trees.filter((a) => Math.hypot(a.x, a.z) >= 30));
  });
  it('высота между узлами сетки согласована с узлами', () => {
    for (const { position: p } of [t.near, t.far]) {
      // Крайние кольца дали служат юбкой и горизонтом, высоту по ним не спрашивают.
      const from = p === t.far.position ? t.far.cols * 6 : 0;
      for (let k = from + 1; k < p.length / 3 - from; k += 997) expect(Math.abs(t.heightAt(p[k * 3], p[k * 3 + 2]) - p[k * 3 + 1])).toBeLessThan(0.15);
    }
  });
  it('дальний лес стоит вокруг участка, вне воды и ниже снега', () => {
    const far = plantFar(base, t);
    expect(far.length).toBeGreaterThan(1500);
    expect(far.length).toBeLessThan(10000);
    for (const a of far) {
      expect(Math.max(Math.abs(a.x), Math.abs(a.z))).toBeGreaterThanOrEqual(t.half);
      expect(a.y).toBeGreaterThan(t.water!);
      expect(a.y).toBeLessThan(t.snowLine + 1);
    }
    expect(plantFar(base, t)).toEqual(far);
    expect(plantFar(doc((x) => (x.settings.plant.far = 0)), t)).toHaveLength(0);
  });
  it('у каждого рельефа и биома конечные высоты и цвета, а даль сходится с участком', () => {
    for (const b of BIOMES) {
      const d = doc();
      applyBiome(d, b);
      const { t: land } = grow(d);
      for (const p of [land.near, land.far]) {
        for (const list of [p.position, p.normal, p.color, p.splat]) expect(list.every(Number.isFinite), b.label).toBe(true);
        for (let i = 1; i < p.normal.length; i += 3) if (p.normal[i] <= 0) throw new Error(`${b.label}: нормаль смотрит вниз`);
      }
      let gap = 0;
      for (let i = 0; i < 200; i++) {
        const z = (i / 200 - 0.5) * land.half * 1.9;
        gap = Math.max(gap, Math.abs(land.heightAt(land.half, z) - land.heightAt(land.half + 0.01, z)));
      }
      expect(gap, b.label).toBeLessThan(d.settings.terrain.relief * 0.2);
    }
  }, 60000);
  it('ползунок дальности отодвигает границу простых крон', () => {
    const edge = (detail: number) => Math.max(...plantFar(base, t, detail).map((a) => Math.hypot(a.x, a.z)));
    expect(edge(0.5)).toBeLessThan(edge(1) * 0.85);
    expect(edge(4)).toBeGreaterThan(edge(1) * 1.8);
    expect(plantFar(base, t, 4).length).toBeGreaterThan(plantFar(base, t).length * 2);
    const run = plantRemote(base, t, 4);
    let step = run.next();
    while (!step.done) step = run.next();
    // Простые кроны начинаются там, где кончились подробные деревья: без дыры и без наложения.
    let first = Infinity;
    for (const a of step.value) first = Math.min(first, Math.hypot(a.x, a.z));
    expect(Math.abs(first - edge(4))).toBeLessThan(12);
  }, 30000);
  it('поляна под дерево редактора ровная и сухая в любом биоме', () => {
    for (const b of BIOMES) {
      const d = doc();
      applyBiome(d, b);
      const land = new Terrain();
      land.glade = 1.2;
      land.generate(d.settings);
      land.shape(null);
      land.paint(null);
      expect(Math.abs(land.heightAt(0, 0)), b.label).toBeLessThan(0.01);
      for (let i = 0; i < 16; i++) {
        const [x, z] = [Math.cos(i * 0.39) * 9, Math.sin(i * 0.39) * 9];
        expect(Math.abs(land.heightAt(x, z)), b.label).toBeLessThan(0.3);
        if (land.water !== null) expect(land.heightAt(x, z), b.label).toBeGreaterThan(land.water + 0.4);
      }
      // У корней голая земля, трава начинается дальше.
      expect(land.cover(1, 0, 0) + land.cover(3, 0, 0), b.label).toBeGreaterThan(0.5);
    }
  }, 30000);
  it('без пород и с пустыми данными не падает', () => {
    expect(grow(doc((x) => (x.species = []))).trees).toHaveLength(0);
    expect(completeForest(null).species).toEqual([]);
  });
});

describe('разбор HDRI', () => {
  it('находит солнце и вынимает его из рассеянного света', () => {
    const w = 64;
    const h = 32;
    const data = new Float32Array(w * h * 4).fill(0.5);
    const [sx, sy] = [48, 6];
    data.set([5000, 4000, 3000, 1], (sy * w + sx) * 4);
    const s = analyzeSky(data, w, h, true);
    const el = (1 - (sy + 0.5) / h - 0.5) * Math.PI;
    expect(s.sunDirection.y).toBeCloseTo(Math.sin(el), 1);
    expect(s.sunDirection.z).toBeGreaterThan(0);
    expect(s.sunColor.r).toBe(1);
    expect(s.sunColor.b).toBeCloseTo(0.6, 1);
    expect(Math.max(...s.ambientData)).toBeLessThan(200);
  });
});
