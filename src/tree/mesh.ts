import { lerp, Noise2, smoothstep } from '../core/random';
import {
  add, Cell, cross, dot, hexToLinear, Kind, mix3, norm, perpendicular, sampleStem, trunkSurface,
  type LeafSite, type Stem, type TreeGraph, type V3,
} from './skeleton';

export interface MeshData {
  position: Float32Array;
  normal: Float32Array;
  uv: Float32Array;
  color: Float32Array;
  wind: Float32Array;
  /** Трепет: вес и фаза, только у листвы. */
  flutter: Float32Array;
  index: Uint32Array;
}

/**
 * Уровни детализации: доля листьев, во сколько раз крупнее каждый, грани и шаг колец.
 * Ветки тоньше thin от высоты дерева пропускаются: на таком расстоянии они меньше пикселя.
 * roots: до какого порядка видны корни; fine: есть ли лианы и плоды; px: при какой высоте в пикселях уровень включается.
 */
export const LODS = [
  { leaves: 1, scale: 1, sides: 1, step: 1, maxLevel: 9, thin: 0, roots: 2, fine: true, px: 260 },
  { leaves: 0.5, scale: 1.38, sides: 0.75, step: 1, maxLevel: 3, thin: 0.0016, roots: 1, fine: true, px: 130 },
  { leaves: 0.22, scale: 1.85, sides: 0.6, step: 2, maxLevel: 2, thin: 0.0028, roots: 0, fine: true, px: 80 },
  { leaves: 0.11, scale: 2.5, sides: 0.5, step: 3, maxLevel: 2, thin: 0.0055, roots: 0, fine: true, px: 50 },
  { leaves: 0.055, scale: 3.3, sides: 0.4, step: 4, maxLevel: 1, thin: 0.008, roots: -1, fine: false, px: 26 },
  // Дальний лес на горах: силуэт из полусотни крупных карточек и ствол-призма.
  { leaves: 0, scale: 1, sides: 0.1, step: 9, maxLevel: 0, thin: 0.01, roots: -1, fine: false, px: 0 },
] as const;
/** Номер самого дешёвого уровня. */
export const FAR_LOD = LODS.length - 1;
const FAR_CARDS = 48;

/** Собирает вершины в растущие типизированные массивы: заметно быстрее обычных. */
class Builder {
  private room = 4096;
  private n = 0;
  private pos = new Float32Array(this.room * 3);
  private nor = new Float32Array(this.room * 3);
  private uvs = new Float32Array(this.room * 2);
  private col = new Float32Array(this.room * 3);
  private win = new Float32Array(this.room * 4);
  private flu = new Float32Array(this.room * 2);
  private idx = new Uint32Array(this.room * 6);
  private m = 0;

  get size(): number {
    return this.n;
  }

  private widen(): void {
    this.room *= 2;
    const grow = (old: Float32Array) => {
      const next = new Float32Array(old.length * 2);
      next.set(old);
      return next;
    };
    this.pos = grow(this.pos);
    this.nor = grow(this.nor);
    this.uvs = grow(this.uvs);
    this.col = grow(this.col);
    this.win = grow(this.win);
    this.flu = grow(this.flu);
  }

  vertex(p: V3, n: V3, u: number, v: number, c: V3, w: readonly number[], flutter = 0, phase = 0): void {
    if (this.n === this.room) this.widen();
    const i = this.n++;
    const a = i * 3;
    const b = i * 2;
    const d = i * 4;
    this.pos[a] = p[0];
    this.pos[a + 1] = p[1];
    this.pos[a + 2] = p[2];
    this.nor[a] = n[0];
    this.nor[a + 1] = n[1];
    this.nor[a + 2] = n[2];
    this.col[a] = c[0];
    this.col[a + 1] = c[1];
    this.col[a + 2] = c[2];
    this.uvs[b] = u;
    this.uvs[b + 1] = v;
    this.flu[b] = flutter;
    this.flu[b + 1] = phase;
    this.win[d] = w[0];
    this.win[d + 1] = w[1];
    this.win[d + 2] = w[2];
    this.win[d + 3] = w[3];
  }

  tri(a: number, b: number, c: number): void {
    if (this.m + 3 > this.idx.length) {
      const next = new Uint32Array(this.idx.length * 2);
      next.set(this.idx);
      this.idx = next;
    }
    this.idx[this.m++] = a;
    this.idx[this.m++] = b;
    this.idx[this.m++] = c;
  }

  finish(): MeshData {
    const n = this.n;
    return {
      position: this.pos.slice(0, n * 3),
      normal: this.nor.slice(0, n * 3),
      uv: this.uvs.slice(0, n * 2),
      color: this.col.slice(0, n * 3),
      wind: this.win.slice(0, n * 4),
      flutter: this.flu.slice(0, n * 2),
      index: this.idx.slice(0, this.m),
    };
  }
}

const SIDES = { trunk: 22, fork: 12, root: 8, vine: 4, branch: [0, 8, 5, 3, 3] };

export function buildWood(graph: TreeGraph, lod: number): MeshData {
  const { params } = graph;
  const q = LODS[lod];
  const out = new Builder();
  const bark = hexToLinear(params.bark.color);
  const mossCol = hexToLinear(params.bark.mossColor);
  const vineCol = mix3(hexToLinear(params.vines.color), [0.12, 0.08, 0.04], 0.55);
  const noise = new Noise2(params.seed ^ 0x51ab);
  const main = graph.stems[0];

  const tint = (p: V3, n: V3, kind: Kind, level: number, light = graph.occlusion(p)): V3 => {
    const ao = lerp(0.42, 1, light);
    if (kind === Kind.Vine) return [vineCol[0] * ao, vineCol[1] * ao, vineCol[2] * ao];
    const grime = 1 + noise.at(p[0] * 1.7 + p[1] * 0.6, p[2] * 1.7 - p[1] * 0.4) * 0.22;
    let c: V3 = [bark[0] * grime, bark[1] * grime, bark[2] * grime];
    if (params.bark.moss > 0 && level < 2) {
      const patch = noise.fbm(p[0] * 1.6 + p[1] * 0.5, p[2] * 1.6 + p[1] * 0.8, 2);
      const height = 1 - smoothstep(0, params.trunk.height * 0.65, p[1]);
      const amount = patch + n[1] * 0.55 - n[2] * 0.35 + height * 0.7 + params.bark.moss * 1.6 - 1.45;
      c = mix3(c, mossCol, smoothstep(-0.1, 0.35, amount) * 0.9);
    }
    // Затенение у самой земли, где корни и ствол сходятся.
    const ground = lerp(0.62, 1, smoothstep(-0.05, params.trunk.radius * 1.2, p[1]));
    return [c[0] * ao * ground, c[1] * ao * ground, c[2] * ao * ground];
  };

  for (const stem of graph.stems) {
    // Без листвы силуэт держится на ветках, поэтому у голого дерева главные остаются.
    const deepest = lod === FAR_LOD && graph.leaves.length === 0 ? 1 : q.maxLevel;
    if (stem.kind === Kind.Branch && (stem.level > deepest || stem.rad[0] < q.thin * params.trunk.height)) continue;
    if (stem.kind === Kind.Root && stem.level > q.roots) continue;
    if (stem.kind === Kind.Vine && !q.fine) continue;
    if (stem === main && lod < FAR_LOD) {
      addTrunk(out, graph, stem, noise, tint, Math.max(6, Math.round(SIDES.trunk * q.sides)), q.step);
      continue;
    }
    const base = stem.kind === Kind.Trunk ? SIDES.fork : stem.kind === Kind.Root ? SIDES.root : stem.kind === Kind.Vine ? SIDES.vine : SIDES.branch[Math.min(4, stem.level)];
    const fine = stem.rad[0] < 0.035;
    addTube(out, stem, Math.max(3, Math.round((fine ? 3 : base) * q.sides)), fine ? Math.max(2, q.step) : q.step, params.bark.scale, tint, graph.occlusion);
  }
  return out.finish();
}

type Tint = (p: V3, n: V3, kind: Kind, level: number, light?: number) => V3;

function addTrunk(out: Builder, graph: TreeGraph, stem: Stem, noise: Noise2, tint: Tint, sides: number, step: number): void {
  const { params } = graph;
  const R = params.trunk.radius;
  const H = params.trunk.height;
  // Кольца гуще у комля, где форма меняется быстрее всего; первое кольцо уходит под землю.
  const ys: number[] = [-R * 1.6];
  for (const k of [0, 0.35, 0.75, 1.3, 2, 3, 4.4]) if (k * R < H * 0.4) ys.push(k * R);
  const first = ys[ys.length - 1];
  const rest = Math.max(4, Math.ceil(TRUNK_RINGS / step));
  for (let i = 1; i <= rest; i++) ys.push(lerp(first, H, i / rest));

  const repeat = Math.max(1, Math.round((R * 4.4) / params.bark.scale));
  const grid: V3[][] = ys.map((y) => {
    const at = sampleStem(stem, y / H);
    return Array.from({ length: sides + 1 }, (_, j): V3 => {
      const a = (j / sides) * Math.PI * 2;
      const r = trunkSurface(params, graph.rootAngles, noise, at.r, y, a);
      return [at.p[0] + Math.cos(a) * r, y, at.p[2] + Math.sin(a) * r];
    });
  });
  const start = out.size;
  grid.forEach((ring, i) => {
    const at = sampleStem(stem, ys[i] / H);
    ring.forEach((p, j) => {
      const du = add(ring[(j % sides) + 1], ring[(j % sides || sides) - 1], -1);
      const dv = add(grid[Math.min(ys.length - 1, i + 1)][j], grid[Math.max(0, i - 1)][j], -1);
      let n = norm(cross(dv, du));
      const radial: V3 = [p[0] - at.p[0], 0, p[2] - at.p[2]];
      if (dot(n, radial) < 0) n = [-n[0], -n[1], -n[2]];
      out.vertex(p, n, (j / sides) * repeat, ys[i] / (1.7 * params.bark.scale), tint(p, n, Kind.Trunk, 0), [0, 0, 0, 0]);
    });
  });
  stitch(out, start, ys.length, sides);
}

const TRUNK_RINGS = 26;

function stitch(out: Builder, start: number, rings: number, sides: number): void {
  const row = sides + 1;
  for (let i = 0; i < rings - 1; i++) {
    for (let j = 0; j < sides; j++) {
      const a = start + i * row + j;
      out.tri(a, a + row, a + 1);
      out.tri(a + 1, a + row, a + row + 1);
    }
  }
}

function addTube(out: Builder, stem: Stem, sides: number, step: number, scale: number, tint: Tint, occlusion: (p: V3) => number): void {
  const picks: number[] = [];
  for (let i = 0; i < stem.count - 1; i += step) picks.push(i);
  picks.push(stem.count - 1);
  const start = out.size;
  const repeat = Math.max(1, Math.round((stem.rad[0] * 4.4) / scale));
  let side: V3 | null = null;
  let along = 0;
  let prev: V3 | null = null;
  for (const i of picks) {
    const at = sampleStem(stem, i / (stem.count - 1));
    side = side ? norm(add(side, at.d, -dot(side, at.d))) : perpendicular(at.d);
    const up = cross(at.d, side);
    if (prev) along += Math.hypot(at.p[0] - prev[0], at.p[1] - prev[1], at.p[2] - prev[2]);
    prev = at.p;
    const light = occlusion(at.p);
    const thin = sides <= 3 ? tint(at.p, [0, 0.3, 0], stem.kind, stem.level, light) : null;
    for (let j = 0; j <= sides; j++) {
      const a = (-j / sides) * Math.PI * 2;
      const c = Math.cos(a);
      const s = Math.sin(a);
      const n: V3 = [side[0] * c + up[0] * s, side[1] * c + up[1] * s, side[2] * c + up[2] * s];
      const p = add(at.p, n, at.r);
      out.vertex(p, n, (j / sides) * repeat, along / (1.7 * scale), thin ?? tint(p, n, stem.kind, stem.level, light), at.w);
    }
  }
  stitch(out, start, picks.length, sides);
}

const CELL_UV: Record<Cell, [number, number]> = {
  [Cell.Leaf]: [0, 0],
  [Cell.VineLeaf]: [0.5, 0],
  [Cell.Flower]: [0, 0.5],
  [Cell.Solid]: [0.5, 0.5],
};

/** Крупные карточки вместо листвы. Их размер следует ширине кроны на той же высоте, и ель остаётся конусом. */
function farCrown(graph: TreeGraph): LeafSite[] {
  const { leaves } = graph;
  if (!leaves.length) return [];
  const bands = 10;
  let lo = Infinity;
  let hi = -Infinity;
  for (const l of leaves) {
    lo = Math.min(lo, l.p[1]);
    hi = Math.max(hi, l.p[1]);
  }
  const band = (y: number) => Math.min(bands - 1, Math.floor(((y - lo) / (hi - lo + 1e-6)) * bands));
  const width = new Float32Array(bands);
  for (const l of leaves) {
    const b = band(l.p[1]);
    width[b] = Math.max(width[b], Math.hypot(l.p[0], l.p[2]));
  }
  const crown = Math.max(graph.radius, 0.5);
  return leaves.slice(0, FAR_CARDS).map((l) => {
    const size = Math.min(crown * 0.75, Math.max(crown * 0.22, width[band(l.p[1])] * 0.85));
    return { ...l, size, aspect: Math.max(l.aspect, 0.6), p: add(l.p, l.axis, -size * 0.55) };
  });
}

export function buildFoliage(graph: TreeGraph, lod: number): MeshData {
  const q = LODS[lod];
  const out = new Builder();

  const card = (l: LeafSite, scale: number) => {
    const [u0, v0] = CELL_UV[l.cell];
    const size = l.size * scale;
    const half = (size * l.aspect * (l.aspect < 0.3 ? Math.sqrt(scale) : 1)) / 2;
    const right = norm(cross(l.axis, l.face));
    const shadeAo = lerp(0.3, 1, l.ao);
    const c: V3 = [l.color[0] * shadeAo, l.color[1] * shadeAo, l.color[2] * lerp(shadeAo, 1, 0.12)];
    const at = out.size;
    // Отрицательная фаза помечает карточки дальних уровней: зимой они изображают голые ветки.
    const phase = !q.fine ? -l.phase - 1e-4 : l.phase;
    const tip = add(l.p, l.axis, size);
    // Лёгкий изгиб кончика вниз оживляет силуэт.
    tip[1] -= size * 0.12;
    const m = 0.012;
    out.vertex(add(l.p, right, -half), l.shade, u0 + m, v0 + m, c, l.wind, 0, phase);
    out.vertex(add(l.p, right, half), l.shade, u0 + 0.5 - m, v0 + m, c, l.wind, 0, phase);
    out.vertex(add(tip, right, half), l.shade, u0 + 0.5 - m, v0 + 0.5 - m, c, l.wind, size, phase);
    out.vertex(add(tip, right, -half), l.shade, u0 + m, v0 + 0.5 - m, c, l.wind, size, phase);
    out.tri(at, at + 1, at + 2);
    out.tri(at, at + 2, at + 3);
  };

  const take = (list: LeafSite[]) => {
    const n = Math.ceil(list.length * q.leaves);
    for (let i = 0; i < n; i++) card(list[i], q.scale);
  };
  if (lod === FAR_LOD) {
    for (const l of farCrown(graph)) card(l, 1);
    return out.finish();
  }
  take(graph.leaves);
  take(graph.vineLeaves);

  if (q.fine) {
    for (const f of graph.fruits) {
      const at = out.size;
      const c: V3 = [f.color[0] * f.ao, f.color[1] * f.ao, f.color[2] * f.ao];
      const rows = 5;
      const cols = 6;
      for (let i = 0; i <= rows; i++) {
        const phi = (i / rows) * Math.PI;
        for (let j = 0; j <= cols; j++) {
          const th = (j / cols) * Math.PI * 2;
          const n: V3 = [Math.sin(phi) * Math.cos(th), Math.cos(phi), Math.sin(phi) * Math.sin(th)];
          const p: V3 = [f.p[0] + (n[0] * f.size) / 2, f.p[1] + (n[1] * f.size * f.stretch) / 2, f.p[2] + (n[2] * f.size) / 2];
          out.vertex(p, n, 0.75, 0.75, c, f.wind, f.size * 0.4, f.phase);
        }
      }
      for (let i = 0; i < rows; i++) {
        for (let j = 0; j < cols; j++) {
          const a = at + i * (cols + 1) + j;
          out.tri(a, a + 1, a + cols + 1);
          out.tri(a + 1, a + cols + 2, a + cols + 1);
        }
      }
    }
  }
  return out.finish();
}
