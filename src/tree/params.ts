export type CrownShape = 'sphere' | 'dome' | 'cone' | 'cylinder' | 'flame' | 'umbrella' | 'inverse';
export type LeafType = 'oak' | 'maple' | 'oval' | 'round' | 'willow' | 'needle' | 'palm' | 'blossom';
export type BarkType = 'ridged' | 'plates' | 'birch' | 'smooth' | 'rings';
export type FruitType = 'none' | 'fruit' | 'cone' | 'flower';

export interface TreeParams {
  name: string;
  seed: number;
  trunk: {
    height: number;
    radius: number;
    taper: number;
    curve: number;
    lean: number;
    flare: number;
    bulge: number;
    forks: number;
    forkHeight: number;
    forkAngle: number;
  };
  bark: { type: BarkType; color: string; relief: number; scale: number; moss: number; mossColor: string };
  branches: {
    levels: number;
    count: number;
    whorl: number;
    start: number;
    shape: CrownShape;
    length: number;
    angle: number;
    angleVar: number;
    curve: number;
    lift: number;
    thickness: number;
    subCount: number;
    subLength: number;
    subAngle: number;
    flat: number;
  };
  roots: {
    count: number;
    length: number;
    radius: number;
    rise: number;
    curve: number;
    forks: number;
    stilt: number;
  };
  leaves: {
    type: LeafType;
    count: number;
    size: number;
    sizeVar: number;
    colorA: string;
    colorB: string;
    droop: number;
    spread: number;
    fluff: number;
    glow: number;
    /** 1: сбрасывает листву на зиму, 0: вечнозелёное. */
    fall: number;
    autumnA: string;
    autumnB: string;
    bloom: number;
    bloomColor: string;
  };
  vines: {
    hanging: number;
    hangLength: number;
    wrap: number;
    wrapTurns: number;
    wrapHeight: number;
    thickness: number;
    leaves: number;
    leafSize: number;
    color: string;
  };
  fruits: { type: FruitType; count: number; size: number; color: string };
  flex: { trunk: number; branches: number; leaves: number };
}

export const DEFAULT_TREE: TreeParams = {
  name: 'Дуб',
  seed: 1207,
  trunk: {
    height: 9, radius: 0.46, taper: 0.8, curve: 0.3, lean: 0, flare: 0.8, bulge: 0,
    forks: 1, forkHeight: 0.36, forkAngle: 26,
  },
  bark: { type: 'ridged', color: '#7a614a', relief: 1, scale: 1, moss: 0.3, mossColor: '#6d7f35' },
  branches: {
    levels: 3, count: 28, whorl: 1, start: 0.27, shape: 'dome', length: 0.5, angle: 64, angleVar: 12,
    curve: 0.4, lift: 0.18, thickness: 0.55, subCount: 7, subLength: 0.5, subAngle: 48, flat: 0.1,
  },
  roots: { count: 7, length: 2.6, radius: 0.42, rise: 0.8, curve: 0.5, forks: 1, stilt: 0 },
  leaves: {
    type: 'oak', count: 13000, size: 0.5, sizeVar: 0.4, colorA: '#4f7a2b', colorB: '#8aa63c',
    droop: 0.2, spread: 0.6, fluff: 0.7, glow: 0.6,
    fall: 1, autumnA: '#d39a35', autumnB: '#a5481f', bloom: 0.12, bloomColor: '#f6e3e6',
  },
  vines: {
    hanging: 0, hangLength: 3, wrap: 0, wrapTurns: 2.5, wrapHeight: 0.6, thickness: 0.03,
    leaves: 0.6, leafSize: 0.2, color: '#4d7a34',
  },
  fruits: { type: 'none', count: 60, size: 0.1, color: '#c8402f' },
  flex: { trunk: 0.3, branches: 0.5, leaves: 0.6 },
};

type Patch = { [K in keyof TreeParams]?: TreeParams[K] extends object ? Partial<TreeParams[K]> : TreeParams[K] };

/** Дополняет частичное описание значениями по умолчанию, лишние и битые поля отбрасывает. */
export function completeTree(patch: unknown): TreeParams {
  const out = structuredClone(DEFAULT_TREE) as unknown as Record<string, unknown>;
  mergeKnown(out, patch);
  const tree = out as unknown as TreeParams;
  // Деревья, сохранённые до появления сезонов: хвоя и пальмы зимой не облетают.
  const given = (patch as { leaves?: { fall?: unknown } } | null | undefined)?.leaves?.fall;
  if (typeof given !== 'number' && (tree.leaves.type === 'needle' || tree.leaves.type === 'palm')) tree.leaves.fall = 0;
  return tree;
}

/** Копирует в target только известные поля совпадающего типа. */
export function mergeKnown(target: Record<string, unknown>, source: unknown): void {
  if (typeof source !== 'object' || source === null) return;
  const src = source as Record<string, unknown>;
  for (const key of Object.keys(target)) {
    const cur = target[key];
    const val = src[key];
    if (typeof cur === 'object' && cur !== null && !Array.isArray(cur)) {
      mergeKnown(cur as Record<string, unknown>, val);
    } else if (typeof val === typeof cur && (typeof val !== 'number' || Number.isFinite(val))) {
      target[key] = val;
    }
  }
}

const preset = (p: Patch): TreeParams => completeTree(p);

export const PRESETS: TreeParams[] = [
  DEFAULT_TREE,
  preset({
    name: 'Берёза', seed: 311,
    trunk: { height: 11, radius: 0.2, taper: 0.88, curve: 0.22, flare: 0.35, forks: 0 },
    bark: { type: 'birch', color: '#e6e0d4', relief: 0.5, moss: 0 },
    branches: { count: 30, start: 0.28, shape: 'flame', length: 0.27, angle: 48, lift: -0.35, thickness: 0.4, subCount: 6, subLength: 0.62, curve: 0.3 },
    roots: { count: 5, length: 1.1, radius: 0.35, rise: 0.35 },
    leaves: { type: 'round', count: 8000, size: 0.3, colorA: '#6d9433', colorB: '#b3bf4a', droop: 0.6, autumnA: '#ecc13a', autumnB: '#d18f2b', bloom: 0 },
    flex: { trunk: 0.5, branches: 0.8, leaves: 0.8 },
  }),
  preset({
    name: 'Ель', seed: 77,
    trunk: { height: 13, radius: 0.32, taper: 0.95, curve: 0.05, flare: 0.4, forks: 0 },
    bark: { type: 'plates', color: '#6b5040', moss: 0.2 },
    branches: { levels: 2, count: 84, whorl: 6, start: 0.1, shape: 'cone', length: 0.33, angle: 98, angleVar: 6, curve: 0.12, lift: 0.1, thickness: 0.3, subCount: 12, subLength: 0.34, subAngle: 55, flat: 0.85 },
    roots: { count: 6, length: 1.5, radius: 0.35, rise: 0.4 },
    leaves: { type: 'needle', count: 14000, size: 0.4, colorA: '#24482f', colorB: '#4a7046', droop: 0.35, spread: 0.45, fluff: 0.6, glow: 0.25 },
    fruits: { type: 'cone', count: 40, size: 0.12, color: '#7a4e2c' },
    flex: { trunk: 0.35, branches: 0.35, leaves: 0.3 },
  }),
  preset({
    name: 'Сосна', seed: 58,
    trunk: { height: 14, radius: 0.34, taper: 0.8, curve: 0.22, flare: 0.3, forks: 0 },
    bark: { type: 'plates', color: '#a3663f', moss: 0 },
    branches: { levels: 3, count: 26, whorl: 3, start: 0.55, shape: 'dome', length: 0.3, angle: 78, angleVar: 14, curve: 0.45, lift: 0.4, thickness: 0.42, subCount: 6, subLength: 0.45, flat: 0.5 },
    roots: { count: 6, length: 1.8, radius: 0.36, rise: 0.5 },
    leaves: { type: 'needle', count: 8000, size: 0.46, colorA: '#3a5c33', colorB: '#6d8a45', droop: 0, spread: 0.7, fluff: 0.7, glow: 0.3 },
    flex: { trunk: 0.45, branches: 0.4, leaves: 0.3 },
  }),
  preset({
    name: 'Ива', seed: 905,
    trunk: { height: 7.5, radius: 0.48, taper: 0.75, curve: 0.5, lean: 5, flare: 0.7, forks: 2, forkHeight: 0.3, forkAngle: 32 },
    bark: { type: 'ridged', color: '#75654d', moss: 0.4 },
    branches: { count: 22, start: 0.45, shape: 'dome', length: 0.5, angle: 52, curve: 0.3, lift: -0.6, thickness: 0.42, subCount: 10, subLength: 0.95, subAngle: 32, flat: 0 },
    roots: { count: 8, length: 2.4, radius: 0.4 },
    leaves: { type: 'willow', count: 19000, size: 0.46, colorA: '#6f8f3a', colorB: '#a9b957', droop: 0.95, spread: 0.3, fluff: 0.6, autumnA: '#d8bd4c', autumnB: '#a3873a', bloom: 0 },
    flex: { trunk: 0.25, branches: 1, leaves: 0.9 },
  }),
  preset({
    name: 'Сакура', seed: 2024,
    trunk: { height: 6, radius: 0.34, taper: 0.75, curve: 0.65, lean: 8, flare: 0.6, forks: 2, forkHeight: 0.28, forkAngle: 38 },
    bark: { type: 'rings', color: '#5e4640', moss: 0.1 },
    branches: { count: 16, start: 0.36, shape: 'umbrella', length: 0.62, angle: 60, curve: 0.5, lift: 0.12, subCount: 7, subLength: 0.5 },
    roots: { count: 6, length: 1.8, radius: 0.4 },
    leaves: { type: 'blossom', count: 9000, size: 0.34, colorA: '#e79ab4', colorB: '#fbe3ea', droop: 0.1, spread: 0.7, fluff: 0.75, glow: 0.7, autumnA: '#dd8a35', autumnB: '#b23f2a', bloom: 0 },
    flex: { trunk: 0.25, branches: 0.5, leaves: 0.7 },
  }),
  preset({
    name: 'Клён', seed: 411,
    trunk: { height: 9.5, radius: 0.36, curve: 0.25, flare: 0.55, forks: 1, forkHeight: 0.42, forkAngle: 20 },
    bark: { type: 'ridged', color: '#6e5d50', moss: 0.15 },
    branches: { count: 28, start: 0.24, shape: 'sphere', length: 0.42, angle: 54, lift: 0.25 },
    leaves: { type: 'maple', count: 11000, size: 0.46, colorA: '#b8391d', colorB: '#e9a02c', glow: 0.85, autumnA: '#eda32f', autumnB: '#c2321a', bloom: 0 },
  }),
  preset({
    name: 'Пальма', seed: 64,
    trunk: { height: 9, radius: 0.24, taper: 0.35, curve: 0.45, lean: 12, flare: 0.7, forks: 0 },
    bark: { type: 'rings', color: '#92785a', moss: 0 },
    branches: { levels: 1, count: 20, whorl: 1, start: 0.955, shape: 'cylinder', length: 0.4, angle: 74, angleVar: 28, curve: 0.08, lift: -0.8, thickness: 0.16, flat: 1 },
    roots: { count: 10, length: 0.7, radius: 0.2, rise: 0.3, forks: 0 },
    leaves: { type: 'palm', count: 1900, size: 0.95, sizeVar: 0.15, colorA: '#4c7d2e', colorB: '#93ab42', droop: 0.35, spread: 0.6, fluff: 0.25, glow: 0.7 },
    fruits: { type: 'fruit', count: 0, size: 0.16, color: '#7b5a35' },
    flex: { trunk: 0.7, branches: 0.7, leaves: 0.5 },
  }),
  preset({
    name: 'Баобаб', seed: 1500,
    trunk: { height: 9, radius: 1.25, taper: 0.62, curve: 0.12, flare: 0.35, bulge: 0.35, forks: 2, forkHeight: 0.66, forkAngle: 34 },
    bark: { type: 'smooth', color: '#a18670', relief: 0.8, moss: 0 },
    branches: { count: 24, start: 0.68, shape: 'umbrella', length: 0.44, angle: 66, curve: 0.6, lift: 0.25, thickness: 0.3, subCount: 6 },
    roots: { count: 9, length: 3, radius: 0.34, rise: 0.5 },
    leaves: { type: 'oval', count: 6000, size: 0.4, colorA: '#5f7f33', colorB: '#9caa4c', autumnA: '#c9a54a', autumnB: '#94713a', bloom: 0.2 },
    flex: { trunk: 0.05, branches: 0.3, leaves: 0.6 },
  }),
  preset({
    name: 'Джунгли', seed: 733,
    trunk: { height: 13, radius: 0.55, taper: 0.7, curve: 0.3, flare: 1.5, forks: 1, forkHeight: 0.55, forkAngle: 24 },
    bark: { type: 'smooth', color: '#73644f', moss: 0.75, mossColor: '#5c7a2c' },
    branches: { count: 20, start: 0.5, shape: 'umbrella', length: 0.42, angle: 64, curve: 0.45, lift: 0.15 },
    roots: { count: 9, length: 3.8, radius: 0.4, rise: 1.4, curve: 0.6, forks: 2, stilt: 0.25 },
    leaves: { type: 'oval', count: 10000, size: 0.46, colorA: '#2f6429', colorB: '#6f9a35', fall: 0 },
    vines: { hanging: 34, hangLength: 5, wrap: 4, wrapTurns: 2, wrapHeight: 0.75, thickness: 0.035, leaves: 0.7, leafSize: 0.24, color: '#528a35' },
    fruits: { type: 'flower', count: 50, size: 0.22, color: '#d8569a' },
  }),
  preset({
    name: 'Сухое', seed: 13,
    trunk: { height: 7.5, radius: 0.42, taper: 0.82, curve: 0.85, lean: 6, flare: 0.8, forks: 1, forkHeight: 0.42, forkAngle: 36 },
    bark: { type: 'ridged', color: '#8a7f74', relief: 1.4, moss: 0 },
    branches: { count: 13, start: 0.32, shape: 'dome', length: 0.5, angle: 60, curve: 0.95, lift: 0.1, thickness: 0.5, subCount: 5 },
    roots: { count: 8, length: 2.8, radius: 0.45, rise: 1.1, curve: 0.9, forks: 2 },
    leaves: { count: 0 },
    flex: { trunk: 0.1, branches: 0.25, leaves: 0.5 },
  }),
];
