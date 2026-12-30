import { Rng } from '../core/random';
import type { Field, Group } from '../ui/controls';
import { readPath, writePath } from '../ui/controls';
import { PRESETS, type TreeParams } from './params';

/** Новое дерево как смесь двух заготовок с небольшими отклонениями в пределах ползунков. */
export function mixTrees(seed: number, groups: Group[]): TreeParams {
  const rng = new Rng(seed);
  const a = PRESETS[rng.int(PRESETS.length)];
  const b = PRESETS[rng.int(PRESETS.length)];
  const out = structuredClone(a);
  out.seed = rng.int(100000);
  out.name = a === b ? `${a.name}, вариация` : `${a.name} × ${b.name}`;
  for (const g of groups) {
    // Листья берём целиком от одного родителя, иначе размеры и форма не подходят друг другу.
    const blend = g.title === 'Листья' || g.title === 'Кора' ? rng.int(2) : rng.range(0, 0.6);
    for (const f of g.fields as Field[]) {
      const va = readPath(a, f.path);
      const vb = readPath(b, f.path);
      if (f.kind === 'range') {
        const jitter = f.step === 1 ? 0 : rng.signed() * 0.05 * (f.max - f.min) * (Number(va) === 0 && Number(vb) === 0 ? 0 : 1);
        const v = Number(va) + (Number(vb) - Number(va)) * blend + jitter;
        writePath(out, f.path, Math.min(f.max, Math.max(f.min, Math.round(v / f.step) * f.step)));
      } else {
        writePath(out, f.path, blend > 0.5 ? vb : va);
      }
    }
  }
  // Одноуровневая крона пальмы не сочетается с листвой других пород.
  if (out.leaves.type === 'palm') out.branches = structuredClone(PRESETS.find((p) => p.leaves.type === 'palm')!.branches);
  else if (out.branches.levels < 2) out.branches.levels = 3;
  if (out.branches.start > 0.8 && out.leaves.type !== 'palm') out.branches.start = 0.4;
  out.leaves.fall = out.leaves.type === 'needle' || out.leaves.type === 'palm' ? 0 : 1;
  return out;
}
