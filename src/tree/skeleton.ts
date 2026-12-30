import { clamp, lerp, Noise2, Rng, smoothstep } from '../core/random';
import type { CrownShape, TreeParams } from './params';

export type V3 = [number, number, number];

export const enum Kind { Trunk, Branch, Root, Vine }

/**
 * Одна ось дерева: ломаная с радиусами и весами ветра.
 * wind хранит по 4 числа на точку: вес и фаза главной ветки, вес и фаза дочерних.
 * Дочерняя ось наследует значения в точке крепления, поэтому при качании ничего не отрывается.
 */
export interface Stem {
  kind: Kind;
  level: number;
  length: number;
  count: number;
  pos: Float32Array;
  rad: Float32Array;
  wind: Float32Array;
}

export interface StemSample {
  p: V3;
  d: V3;
  r: number;
  w: [number, number, number, number];
}

export const enum Cell { Leaf, VineLeaf, Flower, Solid }

export interface LeafSite {
  p: V3;
  /** Направление от черешка к кончику. */
  axis: V3;
  /** Нормаль плоскости листа. */
  face: V3;
  /** Нормаль для освещения: объём кроны вместо отдельной карточки. */
  shade: V3;
  size: number;
  aspect: number;
  cell: Cell;
  color: V3;
  wind: [number, number, number, number];
  phase: number;
  ao: number;
}

export interface FruitSite {
  p: V3;
  size: number;
  stretch: number;
  color: V3;
  wind: [number, number, number, number];
  phase: number;
  ao: number;
}

export interface TreeGraph {
  params: TreeParams;
  stems: Stem[];
  leaves: LeafSite[];
  vineLeaves: LeafSite[];
  fruits: FruitSite[];
  rootAngles: number[];
  height: number;
  radius: number;
  occlusion(p: V3): number;
}

export const TRUNK_POINTS = 28;
const MAX_STEMS = 4500;
const GOLDEN = 2.399963;

export const add = (a: V3, b: V3, s = 1): V3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 1, 0];
};
export const mix3 = (a: V3, b: V3, t: number): V3 => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

/** Любой единичный вектор, перпендикулярный d. */
export function perpendicular(d: V3): V3 {
  return norm(Math.abs(d[1]) < 0.94 ? cross([0, 1, 0], d) : cross([1, 0, 0], d));
}

export function hexToLinear(hex: string): V3 {
  const n = parseInt(hex.replace('#', ''), 16) || 0;
  const c = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return [c((n >> 16) & 255), c((n >> 8) & 255), c(n & 255)];
}

function crownRatio(shape: CrownShape, r: number): number {
  switch (shape) {
    case 'sphere': return 0.25 + 0.75 * Math.sin(Math.PI * clamp(r * 0.9 + 0.08, 0, 1));
    case 'dome': return 0.25 + 0.75 * Math.sin(0.5 * Math.PI * r);
    case 'cone': return 0.06 + 0.94 * r;
    case 'cylinder': return 1;
    case 'flame': return r <= 0.7 ? 0.3 + (0.7 * r) / 0.7 : 0.4 + (0.6 * (1 - r)) / 0.3;
    case 'umbrella': return 0.55 + 0.45 * Math.sin(Math.PI * clamp(1 - r, 0, 1) * 0.8 + 0.5);
    case 'inverse': return 1 - 0.75 * r;
  }
}

export function sampleStem(s: Stem, t: number): StemSample {
  const f = clamp(t, 0, 1) * (s.count - 1);
  const i = Math.min(Math.floor(f), s.count - 2);
  const k = f - i;
  const a = i * 3;
  const b = a + 3;
  const { pos, rad, wind } = s;
  const w = i * 4;
  return {
    p: [lerp(pos[a], pos[b], k), lerp(pos[a + 1], pos[b + 1], k), lerp(pos[a + 2], pos[b + 2], k)],
    d: norm([pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]]),
    r: lerp(rad[i], rad[i + 1], k),
    w: [
      lerp(wind[w], wind[w + 4], k),
      wind[w + 1],
      lerp(wind[w + 2], wind[w + 6], k),
      wind[w + 3],
    ],
  };
}

function makeStem(kind: Kind, level: number, points: V3[], radius: (t: number) => number): Stem {
  const count = points.length;
  const stem: Stem = {
    kind, level, count, length: 0,
    pos: new Float32Array(count * 3),
    rad: new Float32Array(count),
    wind: new Float32Array(count * 4),
  };
  points.forEach((p, i) => {
    stem.pos.set(p, i * 3);
    stem.rad[i] = radius(i / (count - 1));
    if (i > 0) {
      const q = points[i - 1];
      stem.length += Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    }
  });
  return stem;
}

/** Рост ветки: плавное блуждание направления плюс тяга вверх (lift > 0) или вниз (lift < 0). */
function growPath(rng: Rng, origin: V3, dir: V3, length: number, steps: number, curve: number, lift: number): V3[] {
  const points: V3[] = [origin];
  const step = length / steps;
  const pull = Math.min(0.85, (Math.abs(lift) * 2.2) / steps);
  let p = origin;
  let d = dir;
  let bend: V3 = [0, 0, 0];
  for (let i = 0; i < steps; i++) {
    const kick: V3 = [rng.signed(), rng.signed(), rng.signed()];
    bend = add([bend[0] * 0.55, bend[1] * 0.55, bend[2] * 0.55], kick, (curve * 1.5) / Math.sqrt(steps));
    d = norm(add(d, bend));
    if (lift !== 0) d = norm(mix3(d, [0, Math.sign(lift), 0], pull));
    if (p[1] < 0.5 && d[1] < 0) d = norm([d[0], d[1] * 0.1 + 0.05, d[2]]);
    p = add(p, d, step);
    points.push(p);
  }
  return points;
}

/** Вектор под углом angle к d, повёрнутый вокруг d на roll. */
function deflect(d: V3, angle: number, roll: number): V3 {
  const u = perpendicular(d);
  const v = cross(d, u);
  const s = Math.sin(angle);
  const c = Math.cos(angle);
  const cr = Math.cos(roll) * s;
  const sr = Math.sin(roll) * s;
  return norm([
    d[0] * c + u[0] * cr + v[0] * sr,
    d[1] * c + u[1] * cr + v[1] * sr,
    d[2] * c + u[2] * cr + v[2] * sr,
  ]);
}

const tipClose = (t: number, from: number): number => {
  if (t <= from) return 1;
  const k = (t - from) / (1 - from);
  return Math.sqrt(Math.max(0.0004, 1 - k * k));
};

function buildTrunks(params: TreeParams, stems: Stem[]): void {
  const { trunk } = params;
  const rng = new Rng(params.seed).fork(1);
  const noise = new Noise2(rng.int(1e9));
  const H = trunk.height;
  const leanAngle = rng.next() * Math.PI * 2;
  const leanDist = Math.tan((trunk.lean * Math.PI) / 180) * H;
  const forks = Math.round(trunk.forks);
  const fork0 = rng.next() * Math.PI * 2;
  const wobble = trunk.curve * H * 0.13;
  const spread = Math.tan((trunk.forkAngle * Math.PI) / 180);

  const radiusAt = (t: number): number => {
    const bulge = 1 + trunk.bulge * Math.sin(Math.PI * clamp(t / 0.8, 0, 1));
    const afterFork = forks > 0 ? lerp(1, 0.8, smoothstep(trunk.forkHeight, trunk.forkHeight + 0.12, t)) : 1;
    return Math.max(0.01, trunk.radius * (1 - trunk.taper * t) * bulge * afterFork);
  };
  const centre = (t: number): V3 => {
    const env = smoothstep(0, 0.35, t);
    return [
      Math.cos(leanAngle) * leanDist * t ** 1.3 + (noise.at(t * 2.6, 3.1) + noise.at(t * 6.5, 8.2) * 0.3) * wobble * env,
      H * t,
      Math.sin(leanAngle) * leanDist * t ** 1.3 + (noise.at(t * 2.6, 31.7) + noise.at(t * 6.5, 44.5) * 0.3) * wobble * env,
    ];
  };

  const at = (t: number): V3 => {
    const p = centre(t);
    if (forks === 0) return p;
    // Главный ствол уходит в сторону, противоположную развилкам.
    const away = Math.max(0, t - trunk.forkHeight) * H * spread * 0.45;
    return [p[0] - Math.cos(fork0) * away, p[1], p[2] - Math.sin(fork0) * away];
  };
  const points = Array.from({ length: TRUNK_POINTS }, (_, i) => at(i / (TRUNK_POINTS - 1)));
  stems.push(makeStem(Kind.Trunk, 0, points, (t) => radiusAt(t) * tipClose(t, 0.9)));

  for (let f = 0; f < forks; f++) {
    const az = fork0 + (f / forks) * Math.PI * 2 * (forks > 1 ? 0.75 : 1) + rng.signed() * 0.3;
    const t0 = clamp(trunk.forkHeight + rng.signed() * 0.04 + f * 0.05, 0.05, 0.9);
    const top = lerp(0.8, 0.95, rng.next());
    const r0 = radiusAt(t0) * lerp(0.68, 0.82, rng.next());
    const n = 18;
    const pts: V3[] = [];
    for (let i = 0; i < n; i++) {
      const k = i / (n - 1);
      const t = lerp(t0, Math.max(top, t0 + 0.08), k);
      const base = centre(lerp(t0, t, 0.5));
      const out = spread * H * (t - t0) * lerp(1.1, 0.75, k);
      const wob = wobble * 0.7 * smoothstep(0, 0.4, k);
      pts.push([
        base[0] + Math.cos(az) * out + noise.at(k * 3, 60 + f * 9) * wob,
        H * t,
        base[2] + Math.sin(az) * out + noise.at(k * 3, 90 + f * 9) * wob,
      ]);
    }
    stems.push(makeStem(Kind.Trunk, 0, pts, (k) => Math.max(0.01, r0 * (1 - trunk.taper * 0.95 * k)) * tipClose(k, 0.88)));
  }
}

function buildBranches(params: TreeParams, stems: Stem[]): void {
  const { trunk, branches: b } = params;
  const levels = Math.round(b.levels);
  if (levels === 0 || b.count < 1) return;
  const rng = new Rng(params.seed).fork(2);
  const H = trunk.height;
  const rad = Math.PI / 180;
  const leaders = stems.filter((s) => s.kind === Kind.Trunk);
  const spans = leaders.map((s) => {
    const y0 = s.pos[1] / H;
    const y1 = s.pos[(s.count - 1) * 3 + 1] / H;
    return { s, y0, y1, from: Math.max(b.start, y0 + (y0 > 0 ? 0.06 : 0)) };
  });
  const total = spans.reduce((sum, x) => sum + Math.max(0, x.y1 - x.from), 0);
  let frontier: Stem[] = [];

  for (const span of spans) {
    const share = Math.max(0, span.y1 - span.from) / (total || 1);
    const n = Math.round(b.count * share);
    const whorl = Math.max(1, Math.round(b.whorl));
    let azimuth = rng.next() * Math.PI * 2;
    for (let i = 0; i < n; i++) {
      const slot = whorl > 1 ? Math.floor(i / whorl) * whorl + whorl / 2 : i + 0.5;
      const u = clamp((slot + rng.signed() * (whorl > 1 ? 0.12 * whorl : 0.45)) / n, 0, 0.995);
      const hf = lerp(span.from, span.y1, u);
      const t = (hf - span.y0) / (span.y1 - span.y0);
      const at = sampleStem(span.s, t);
      azimuth += whorl > 1 ? (Math.PI * 2) / whorl + (i % whorl === 0 ? 0.55 : 0) + rng.signed() * 0.15 : GOLDEN + rng.signed() * 0.35;
      const low = 1 - (hf - b.start) / Math.max(0.01, 1 - b.start);
      const length = Math.max(0.15, H * b.length * crownRatio(b.shape, clamp(low, 0, 1)) * rng.range(0.82, 1.12));
      const angle = (b.angle * lerp(0.62, 1.05, clamp(low, 0, 1)) + rng.signed() * b.angleVar) * rad;
      const dir = deflect(at.d, angle, azimuth);
      const r0 = Math.min(at.r * 0.85, trunk.radius * b.thickness * (length / (H * b.length)) ** 0.7);
      const pts = growPath(rng, at.p, dir, length, 9, b.curve, b.lift);
      const stem = makeStem(Kind.Branch, 1, pts, (k) => Math.max(0.006, r0 * (1 - 0.93 * k)));
      const phase = rng.next() * 6.283;
      for (let j = 0; j < stem.count; j++) {
        const k = j / (stem.count - 1);
        stem.wind.set([k ** 1.5 * length * 0.4, phase, 0, 0], j * 4);
      }
      stems.push(stem);
      frontier.push(stem);
    }
  }

  const refLength = H * b.length;
  for (let level = 2; level <= levels; level++) {
    const next: Stem[] = [];
    const planned = frontier.length * b.subCount;
    const keep = Math.min(1, Math.max(0, MAX_STEMS - stems.length) / Math.max(1, planned));
    for (const parent of frontier) {
      const rel = clamp(parent.length / (refLength * b.subLength ** (level - 2)), 0.15, 1.2);
      const n = Math.max(1, Math.round(b.subCount * Math.sqrt(rel) * keep));
      let roll = rng.next() * Math.PI * 2;
      for (let i = 0; i < n; i++) {
        const t = lerp(0.2, 0.97, (i + 0.5 + rng.signed() * 0.35) / n);
        const at = sampleStem(parent, t);
        roll += GOLDEN + rng.signed() * 0.4;
        const angle = (b.subAngle + rng.signed() * 12) * rad;
        const free = deflect(at.d, angle, roll);
        // Плоская раскладка: побеги чередуются слева и справа, как у ели.
        const side = norm(cross(at.d, [0, 1, 0]));
        const sgn = i % 2 === 0 ? 1 : -1;
        const planar = norm(add([at.d[0] * Math.cos(angle), at.d[1] * Math.cos(angle), at.d[2] * Math.cos(angle)], side, sgn * Math.sin(angle)));
        const dir = norm(mix3(free, planar, b.flat));
        const length = Math.max(0.08, parent.length * b.subLength * (1 - 0.55 * t) * rng.range(0.75, 1.2));
        const r0 = Math.max(0.005, at.r * 0.62);
        const steps = level === 2 ? 6 : 4;
        const pts = growPath(rng, at.p, dir, length, steps, b.curve * 1.1, b.lift * (b.lift < 0 ? 1.5 : 0.8));
        const stem = makeStem(Kind.Branch, level, pts, (k) => Math.max(0.004, r0 * (1 - 0.9 * k)));
        const phase = level === 2 ? rng.next() * 6.283 : at.w[3];
        for (let j = 0; j < stem.count; j++) {
          const k = j / (stem.count - 1);
          stem.wind.set([at.w[0], at.w[1], at.w[2] + k ** 1.4 * length * 0.45, phase], j * 4);
        }
        stems.push(stem);
        next.push(stem);
      }
    }
    frontier = next;
  }
}

function buildRoots(params: TreeParams, stems: Stem[]): number[] {
  const { roots, trunk } = params;
  const n = Math.round(roots.count);
  if (n === 0 || roots.length <= 0) return [];
  const rng = new Rng(params.seed).fork(3);
  const R = trunk.radius;
  const angles: number[] = [];
  const start = rng.next() * Math.PI * 2;

  const grow = (origin: V3, heading0: number, length: number, r0: number, y0: number, depth: number) => {
    const steps = depth === 0 ? 14 : 8;
    const pts: V3[] = [];
    let heading = heading0;
    let drift = 0;
    let [x, , z] = origin;
    const bump = rng.next() * 10;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const undulate = Math.sin(t * 9 + bump) * r0 * 0.3 * t * (1 - t) * 3;
      const y = y0 * (1 - t) ** 2.2 + undulate - t ** 1.6 * r0 * 1.7 + r0 * 0.15 * (1 - t);
      pts.push([x, y, z]);
      drift = drift * 0.6 + rng.signed() * roots.curve * 0.42;
      heading += drift;
      x += (Math.cos(heading) * length) / steps;
      z += (Math.sin(heading) * length) / steps;
    }
    const stem = makeStem(Kind.Root, depth, pts, (t) => Math.max(0.006, r0 * (1 - t) ** 0.75));
    stems.push(stem);
    if (depth >= 2) return;
    const children = depth === 0 ? Math.round(roots.forks) : Math.round(roots.forks / 2);
    for (let c = 0; c < children; c++) {
      const t = rng.range(0.25, 0.7);
      const at = sampleStem(stem, t);
      const side = (c % 2 === 0 ? 1 : -1) * rng.range(0.4, 0.85);
      grow(at.p, Math.atan2(at.d[2], at.d[0]) + side, length * (1 - t) * rng.range(0.7, 1), at.r * 0.75, Math.max(0, at.p[1]), depth + 1);
    }
  };

  const stiltY = roots.stilt * trunk.height * 0.3;
  const main = stems[0];
  for (let i = 0; i < n; i++) {
    const a = start + ((i + rng.signed() * 0.28) / n) * Math.PI * 2;
    angles.push(a);
    const y0 = R * 0.7 * roots.rise * rng.range(0.75, 1.15) + stiltY * rng.range(0.5, 1);
    const c = sampleStem(main, y0 / trunk.height);
    const inside = c.r * 0.5;
    grow([c.p[0] + Math.cos(a) * inside, y0, c.p[2] + Math.sin(a) * inside], a, roots.length * rng.range(0.7, 1.2), R * roots.radius * rng.range(0.8, 1.15), y0, 0);
  }
  return angles;
}

/** Радиус ствола с контрфорсами у основания: выступы совпадают с направлениями корней. */
export function trunkSurface(params: TreeParams, rootAngles: number[], noise: Noise2, r: number, y: number, theta: number): number {
  const R = params.trunk.radius;
  let lobe = rootAngles.length ? 0 : 0.6;
  for (const a of rootAngles) {
    const d = Math.atan2(Math.sin(theta - a), Math.cos(theta - a));
    lobe = Math.max(lobe, Math.exp(-((d / 0.3) ** 2)));
  }
  const flare = params.trunk.flare * Math.exp(-Math.max(0, y) / (R * 1.7)) * (0.25 + 0.85 * lobe);
  const lumps = noise.at(Math.cos(theta) * 1.2 + y * 0.35, Math.sin(theta) * 1.2 + y * 0.9) * 0.09 * params.bark.relief;
  return r * (1 + flare + lumps);
}

function buildVines(params: TreeParams, stems: Stem[], rootAngles: number[]): void {
  const { vines } = params;
  const rng = new Rng(params.seed).fork(4);
  const noise = new Noise2(params.seed ^ 0x51ab);
  const hosts = stems.filter((s) => s.kind === Kind.Branch && s.level === 1);

  if (hosts.length) {
    for (let i = 0; i < Math.round(vines.hanging); i++) {
      const host = hosts[rng.int(hosts.length)];
      const at = sampleStem(host, rng.range(0.25, 0.92));
      const length = Math.min(at.p[1] - 0.25, vines.hangLength * rng.range(0.45, 1.25));
      if (length < 0.3) continue;
      const steps = 10;
      const a = rng.next() * 6.283;
      const sway = length * 0.07;
      const pts = Array.from({ length: steps + 1 }, (_, k): V3 => {
        const t = k / steps;
        return [
          at.p[0] + (Math.sin(t * 4 + a) - Math.sin(a)) * sway,
          at.p[1] - at.r * 0.5 - t * length,
          at.p[2] + (Math.cos(t * 3.4 + a) - Math.cos(a)) * sway,
        ];
      });
      const thick = vines.thickness * rng.range(0.7, 1.3);
      const stem = makeStem(Kind.Vine, 1, pts, (t) => thick * (1 - 0.6 * t));
      const phase = rng.next() * 6.283;
      for (let j = 0; j < stem.count; j++) {
        const k = j / (stem.count - 1);
        stem.wind.set([at.w[0], at.w[1], k ** 1.3 * length * 0.5, phase], j * 4);
      }
      stems.push(stem);
    }
  }

  const main = stems[0];
  for (let i = 0; i < Math.round(vines.wrap); i++) {
    const theta0 = rng.next() * 6.283;
    const dir = rng.next() < 0.5 ? -1 : 1;
    const top = clamp(vines.wrapHeight * rng.range(0.75, 1.1), 0.05, 0.97);
    const steps = Math.ceil(12 + vines.wrapTurns * 10);
    const pts: V3[] = [];
    for (let k = 0; k <= steps; k++) {
      const t = (k / steps) * top;
      const at = sampleStem(main, t);
      const theta = theta0 + dir * vines.wrapTurns * 6.283 * (k / steps) + noise.at(k * 0.21, i * 7.7) * 0.9;
      const r = trunkSurface(params, rootAngles, noise, at.r, at.p[1], theta) + vines.thickness * 0.5;
      pts.push([at.p[0] + Math.cos(theta) * r, at.p[1], at.p[2] + Math.sin(theta) * r]);
    }
    stems.push(makeStem(Kind.Vine, 0, pts, (t) => vines.thickness * 1.3 * (1 - 0.6 * t)));
  }
}

const LEAF_ASPECT: Record<TreeParams['leaves']['type'], number> = {
  oak: 1, maple: 1, oval: 1, round: 1, willow: 0.5, needle: 0.8, palm: 0.15, blossom: 1,
};

function pickStem(cumulative: Float32Array, value: number): number {
  let lo = 0;
  let hi = cumulative.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cumulative[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function buildLeaves(params: TreeParams, stems: Stem[]): LeafSite[] {
  const { leaves: L } = params;
  const count = Math.round(L.count);
  const maxLevel = stems.reduce((m, s) => (s.kind === Kind.Branch ? Math.max(m, s.level) : m), 0);
  if (count === 0 || maxLevel === 0) return [];
  const rng = new Rng(params.seed).fork(5);
  const hosts = stems.filter((s) => s.kind === Kind.Branch && s.level >= Math.max(1, maxLevel - 1));
  const cumulative = new Float32Array(hosts.length);
  let sum = 0;
  hosts.forEach((s, i) => {
    sum += s.length * (s.level === maxLevel ? 1 : 0.3);
    cumulative[i] = sum;
  });
  const colA = hexToLinear(L.colorA);
  const colB = hexToLinear(L.colorB);
  const tint = new Noise2(params.seed ^ 0x77f1);
  const palm = L.type === 'palm';
  const out: LeafSite[] = [];

  for (let i = 0; i < count; i++) {
    const host = hosts[pickStem(cumulative, rng.next() * sum)];
    const inner = host.level === maxLevel ? 0.12 : 0.45;
    const t = lerp(inner, 1, rng.next() ** 0.8);
    const at = sampleStem(host, t);
    let axis: V3;
    let face: V3;
    let size = L.size * (1 + rng.signed() * L.sizeVar);
    if (palm) {
      const side = norm(cross(at.d, [0, 1, 0]));
      const s = rng.next() < 0.5 ? 1 : -1;
      axis = norm(add([side[0] * s, side[1] * s - L.droop, side[2] * s], at.d, 0.35 + t * 0.9));
      face = norm(add(cross(axis, at.d), [0, 0.2, 0], 1));
      if (face[1] < 0) face = [-face[0], -face[1], -face[2]];
      size *= 0.35 + 0.65 * Math.sin(Math.PI * clamp(t * 0.85 + 0.1, 0, 1));
    } else {
      const radial = deflect(at.d, Math.PI / 2, rng.next() * 6.283);
      axis = norm(mix3(at.d, radial, L.spread));
      if (L.droop > 0) axis = norm(mix3(axis, [0, -1, 0], L.droop * 0.75));
      const outward = norm([at.p[0], at.p[1] - params.trunk.height * 0.45, at.p[2]]);
      const rnd: V3 = [rng.signed(), rng.signed() + 0.4, rng.signed()];
      face = norm(cross(axis, norm(cross(add(outward, rnd, 0.9), axis))));
    }
    const patch = tint.fbm(at.p[0] * 0.5 + at.p[1] * 0.21, at.p[2] * 0.5 + at.p[1] * 0.37, 2) * 0.9 + 0.5;
    const c = mix3(colA, colB, clamp(patch + rng.signed() * 0.35, 0, 1));
    const v = rng.range(0.82, 1.15);
    out.push({
      p: at.p, axis, face, shade: face, size, aspect: LEAF_ASPECT[L.type], cell: Cell.Leaf,
      color: [c[0] * v, c[1] * v, c[2] * v],
      wind: at.w, phase: rng.next() * 6.283, ao: 1,
    });
  }
  return out;
}

function buildVineLeaves(params: TreeParams, stems: Stem[]): LeafSite[] {
  const { vines } = params;
  const rng = new Rng(params.seed).fork(6);
  const base = hexToLinear(vines.color);
  const main = stems[0];
  const out: LeafSite[] = [];
  for (const s of stems) {
    if (s.kind !== Kind.Vine) continue;
    const n = Math.round(s.length * vines.leaves * 16);
    for (let i = 0; i < n; i++) {
      const at = sampleStem(s, rng.next());
      const core = s.level === 0 ? sampleStem(main, at.p[1] / params.trunk.height).p : at.p;
      const out3 = s.level === 0 ? norm([at.p[0] - core[0], 0.15, at.p[2] - core[2]]) : norm([rng.signed(), 0.2, rng.signed()]);
      const side = norm(cross(out3, [0, 1, 0]));
      const axis = norm(add(add([side[0], side[1], side[2]].map((v) => v * rng.signed()) as V3, [0, -0.7, 0]), out3, 0.45));
      const v = rng.range(0.7, 1.25);
      out.push({
        p: at.p, axis, face: out3, shade: out3,
        size: vines.leafSize * rng.range(0.65, 1.25), aspect: 1, cell: Cell.VineLeaf,
        color: [base[0] * v, base[1] * v, base[2] * v * 0.9],
        wind: at.w, phase: rng.next() * 6.283, ao: 1,
      });
    }
  }
  // Порядок случаен, чтобы упрощённые уровни детализации могли брать начало списка.
  for (let i = out.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Сетка плотности листвы: сколько света доходит до точки сквозь крону. */
function buildOcclusion(leaves: LeafSite[]): (p: V3) => number {
  if (leaves.length < 50) return () => 1;
  let ext = 1;
  for (const l of leaves) ext = Math.max(ext, Math.abs(l.p[0]), Math.abs(l.p[2]), l.p[1] / 2);
  const N = 24;
  const cell = (ext * 2.02) / N;
  const grid = new Float32Array(N * N * N);
  const idx = (x: number, y: number, z: number) => {
    const i = Math.floor((x + ext) / cell);
    const j = Math.floor(y / cell);
    const k = Math.floor((z + ext) / cell);
    return i < 0 || j < 0 || k < 0 || i >= N || j >= N || k >= N ? -1 : (k * N + j) * N + i;
  };
  for (const l of leaves) {
    const i = idx(l.p[0], l.p[1], l.p[2]);
    if (i >= 0) grid[i] += (l.size * l.size * l.aspect * 0.3) / (cell * cell);
  }
  const dirs: V3[] = [
    [0, 1, 0], [0.8, 0.6, 0], [-0.8, 0.6, 0], [0, 0.6, 0.8], [0, 0.6, -0.8],
    [0.7, 0.1, 0.7], [-0.7, 0.1, 0.7], [0.7, 0.1, -0.7], [-0.7, 0.1, -0.7],
  ];
  // Свет считается один раз на узел сетки и только там, где его спросили.
  const light = new Float32Array(N * N * N).fill(-1);
  const node = (i: number, j: number, k: number): number => {
    if (i < 0 || j < 0 || k < 0 || i >= N || j >= N || k >= N) return 1;
    const at = (k * N + j) * N + i;
    if (light[at] >= 0) return light[at];
    let total = 0;
    for (const d of dirs) {
      let depth = 0;
      for (let s = 1; s <= 7; s++) {
        const a = Math.round(i + d[0] * s);
        const b = Math.round(j + d[1] * s);
        const c = Math.round(k + d[2] * s);
        if (a >= 0 && b >= 0 && c >= 0 && a < N && b < N && c < N) depth += grid[(c * N + b) * N + a];
      }
      total += Math.exp(-depth * 0.42);
    }
    return (light[at] = total / dirs.length);
  };
  return (p) => {
    const x = (p[0] + ext) / cell - 0.5;
    const y = p[1] / cell - 0.5;
    const z = (p[2] + ext) / cell - 0.5;
    const i = Math.floor(x);
    const j = Math.floor(y);
    const k = Math.floor(z);
    const u = x - i;
    const v = y - j;
    const row = (jj: number, kk: number) => lerp(node(i, jj, kk), node(i + 1, jj, kk), u);
    return lerp(lerp(row(j, k), row(j + 1, k), v), lerp(row(j, k + 1), row(j + 1, k + 1), v), z - k);
  };
}

function shadeLeaves(leaves: LeafSite[], params: TreeParams, occlusion: (p: V3) => number): void {
  if (!leaves.length) return;
  const lo: V3 = [1e9, 1e9, 1e9];
  const hi: V3 = [-1e9, -1e9, -1e9];
  for (const l of leaves) {
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], l.p[k]);
      hi[k] = Math.max(hi[k], l.p[k]);
    }
  }
  const c: V3 = [(lo[0] + hi[0]) / 2, lerp(lo[1], hi[1], 0.4), (lo[2] + hi[2]) / 2];
  const e: V3 = [hi[0] - lo[0] + 0.1, hi[1] - lo[1] + 0.1, hi[2] - lo[2] + 0.1];

  // Пучки: листья одной ячейки освещаются как общий объём, поэтому крона читается «облаками».
  const size = Math.max(0.6, Math.max(e[0], e[1], e[2]) / 7);
  const clumps = new Map<number, { p: V3; n: number }>();
  const key = (p: V3) => (Math.round(p[0] / size) + 512) * 1048576 + (Math.round(p[1] / size) + 512) * 1024 + Math.round(p[2] / size) + 512;
  const owner = leaves.map((l) => {
    const k = key(l.p);
    let g = clumps.get(k);
    if (!g) clumps.set(k, (g = { p: [0, 0, 0], n: 0 }));
    g.p[0] += l.p[0];
    g.p[1] += l.p[1];
    g.p[2] += l.p[2];
    g.n++;
    return g;
  });
  const fluff = params.leaves.fluff;
  for (const g of clumps.values()) g.p = [g.p[0] / g.n, g.p[1] / g.n - size * 0.25, g.p[2] / g.n];
  for (let i = 0; i < leaves.length; i++) {
    const l = leaves[i];
    const crown = norm([(l.p[0] - c[0]) / e[0], (l.p[1] - c[1]) / e[1], (l.p[2] - c[2]) / e[2]]);
    const clump = norm(add(l.p, owner[i].p, -1));
    const soft = norm(mix3(crown, clump, 0.45));
    const face = dot(l.face, soft) < 0 ? ([-l.face[0], -l.face[1], -l.face[2]] as V3) : l.face;
    l.shade = norm(mix3(face, soft, fluff));
    l.ao = occlusion(l.p);
  }
}

function buildFruits(params: TreeParams, leaves: LeafSite[], stems: Stem[], occlusion: (p: V3) => number): { fruits: FruitSite[]; flowers: LeafSite[] } {
  const { fruits: F } = params;
  const fruits: FruitSite[] = [];
  const flowers: LeafSite[] = [];
  const count = Math.round(F.count);
  if (F.type === 'none' || count === 0) return { fruits, flowers };
  const rng = new Rng(params.seed).fork(7);
  const color = hexToLinear(F.color);
  const twigs = stems.filter((s) => s.kind === Kind.Branch);
  if (!twigs.length) return { fruits, flowers };
  for (let i = 0; i < count; i++) {
    let p: V3;
    let wind: LeafSite['wind'];
    let shade: V3 = [0, 1, 0];
    if (leaves.length) {
      const l = leaves[rng.int(leaves.length)];
      p = l.p;
      wind = l.wind;
      shade = l.shade;
    } else {
      const at = sampleStem(twigs[rng.int(twigs.length)], rng.range(0.4, 1));
      p = at.p;
      wind = at.w;
    }
    const v = rng.range(0.8, 1.2);
    const c: V3 = [color[0] * v, color[1] * v, color[2] * v];
    const size = F.size * rng.range(0.75, 1.2);
    const phase = rng.next() * 6.283;
    if (F.type === 'flower') {
      const face = norm(add(shade, [rng.signed(), rng.signed(), rng.signed()], 0.35));
      const axis = perpendicular(face);
      const q = add(p, shade, 0.12);
      flowers.push({ p: add(q, axis, -size / 2), axis, face, shade, size, aspect: 1, cell: Cell.Flower, color: c, wind, phase, ao: 1 });
    } else {
      const q = add(add(p, shade, 0.08), [0, -size * 1.2, 0]);
      fruits.push({ p: q, size, stretch: F.type === 'cone' ? 2 : 1, color: c, wind, phase, ao: lerp(0.55, 1, occlusion(q)) });
    }
  }
  return { fruits, flowers };
}

export function growTree(params: TreeParams): TreeGraph {
  const stems: Stem[] = [];
  buildTrunks(params, stems);
  const rootAngles = buildRoots(params, stems);
  buildBranches(params, stems);
  buildVines(params, stems, rootAngles);
  const leaves = buildLeaves(params, stems);
  const vineLeaves = buildVineLeaves(params, stems);
  const occlusion = buildOcclusion(leaves);
  shadeLeaves(leaves, params, occlusion);
  for (const l of vineLeaves) l.ao = occlusion(l.p);
  const { fruits, flowers } = buildFruits(params, leaves, stems, occlusion);

  let height = 0;
  let radius = 0;
  const grow = (x: number, y: number, z: number, pad: number) => {
    height = Math.max(height, y + pad);
    radius = Math.max(radius, Math.hypot(x, z) + pad);
  };
  for (const s of stems) {
    for (let i = 0; i < s.count; i++) grow(s.pos[i * 3], s.pos[i * 3 + 1], s.pos[i * 3 + 2], 0);
  }
  for (const l of leaves) grow(l.p[0], l.p[1], l.p[2], l.size * 0.7);
  return { params, stems, leaves, vineLeaves: [...vineLeaves, ...flowers], fruits, rootAngles, height, radius, occlusion };
}
