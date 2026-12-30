import { describe, expect, it } from 'vitest';
import { buildFoliage, buildWood, LODS, type MeshData } from '../src/tree/mesh';
import { PRESETS } from '../src/tree/params';
import { growTree } from '../src/tree/skeleton';
import { finite } from './helpers';

/** Доля треугольников, лицевая сторона которых совпадает с нормалью. */
function outward(m: MeshData): number {
  let good = 0;
  let all = 0;
  const p = m.position;
  for (let i = 0; i < m.index.length; i += 3) {
    const [a, b, c] = [m.index[i] * 3, m.index[i + 1] * 3, m.index[i + 2] * 3];
    const u = [0, 1, 2].map((k) => p[b + k] - p[a + k]);
    const v = [0, 1, 2].map((k) => p[c + k] - p[a + k]);
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    if (Math.hypot(...n) < 1e-9) continue;
    all++;
    if (n[0] * m.normal[a] + n[1] * m.normal[a + 1] + n[2] * m.normal[a + 2] > 0) good++;
  }
  return good / all;
}

describe.each(PRESETS.map((p) => [p.name, p] as const))('заготовка «%s»', (_, params) => {
  const graph = growTree(params);
  const wood = LODS.map((_, i) => buildWood(graph, i));
  const foliage = LODS.map((_, i) => buildFoliage(graph, i));

  it('строит конечную геометрию', () => {
    expect([...wood, ...foliage].every(finite)).toBe(true);
    for (const m of [...wood, ...foliage]) {
      const max = m.index.reduce((a, b) => Math.max(a, b), -1);
      expect(max).toBeLessThan(m.position.length / 3);
    }
  });
  it('древесина вывернута наружу', () => expect(outward(wood[0])).toBeGreaterThan(0.97));
  it('каждый уровень детализации заметно легче предыдущего', () => {
    const t = LODS.map((_, i) => wood[i].index.length + foliage[i].index.length);
    expect(t[1]).toBeLessThan(t[0] * 0.6);
    expect(t[2]).toBeLessThan(t[1] * 0.6);
    expect(t[3]).toBeLessThan(t[2] * 0.6);
    expect(t[3] / 3).toBeLessThan(320);
  });
  it('высота близка к заданной', () => {
    expect(graph.height).toBeGreaterThan(params.trunk.height * 0.9);
    expect(graph.height).toBeLessThan(params.trunk.height * 1.7);
  });
});
