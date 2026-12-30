import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { Noise2, Rng, smoothstep } from '../core/random';
import { climateUniforms, injectSurface } from '../render/climate';
import { CulledBatch, ORDER, type View } from '../render/culling';
import { WIND_PARS, windUniforms } from '../render/wind';
import { completeTree, type TreeParams } from '../tree/params';
import { hexToLinear, type V3 } from '../tree/skeleton';
import type { PlantedTree } from './planting';
import type { Terrain } from './terrain';
import type { BushKind, ForestSettings } from './types';

// ---------- кусты: маленькие деревья из того же генератора ----------

const bush = (p: object): TreeParams => completeTree(p);

/** Кусты получают ветер, сезоны, снег и уровни детализации от деревьев. */
export const BUSHES: Record<Exclude<BushKind, 'mixed'>, TreeParams[]> = {
  leafy: [
    bush({
      name: 'Куст', seed: 41,
      trunk: { height: 1.3, radius: 0.05, taper: 0.9, curve: 0.5, flare: 0.2, forks: 3, forkHeight: 0.08, forkAngle: 42 },
      branches: { levels: 2, count: 16, start: 0.12, shape: 'sphere', length: 0.62, angle: 58, curve: 0.5, lift: 0.3, thickness: 0.6, subCount: 4 },
      roots: { count: 0 }, bark: { type: 'smooth', color: '#6d5a45', moss: 0 },
      leaves: { type: 'oval', count: 710, size: 0.15, colorA: '#48702c', colorB: '#7c9c3d', autumnA: '#d99a35', autumnB: '#a8372a', bloom: 0.1 },
    }),
    bush({
      name: 'Лещина', seed: 88,
      trunk: { height: 2.3, radius: 0.06, taper: 0.9, curve: 0.4, flare: 0.2, forks: 4, forkHeight: 0.05, forkAngle: 26 },
      branches: { levels: 2, count: 18, start: 0.22, shape: 'dome', length: 0.4, angle: 48, curve: 0.4, lift: 0.2, thickness: 0.6, subCount: 4 },
      roots: { count: 0 }, bark: { type: 'smooth', color: '#7a6650', moss: 0 },
      leaves: { type: 'round', count: 820, size: 0.19, colorA: '#557c30', colorB: '#93ab48', autumnA: '#e6b93a', autumnB: '#c67f2a', bloom: 0 },
    }),
  ],
  flowering: [
    bush({
      name: 'Шиповник', seed: 17,
      trunk: { height: 1.4, radius: 0.045, taper: 0.9, curve: 0.6, flare: 0.2, forks: 4, forkHeight: 0.06, forkAngle: 44 },
      branches: { levels: 2, count: 18, start: 0.12, shape: 'dome', length: 0.62, angle: 60, curve: 0.5, lift: -0.15, thickness: 0.6, subCount: 4 },
      roots: { count: 0 }, bark: { type: 'smooth', color: '#5f4a3a', moss: 0 },
      leaves: { type: 'oval', count: 650, size: 0.13, colorA: '#3f6b2f', colorB: '#6f9240', autumnA: '#cf7a2c', autumnB: '#98301f', bloom: 0.5, bloomColor: '#f3b8cb' },
      fruits: { type: 'flower', count: 46, size: 0.2, color: '#e3799f' },
    }),
    bush({
      name: 'Сирень', seed: 29,
      trunk: { height: 2.2, radius: 0.06, taper: 0.9, curve: 0.4, flare: 0.2, forks: 3, forkHeight: 0.08, forkAngle: 28 },
      branches: { levels: 2, count: 16, start: 0.25, shape: 'sphere', length: 0.42, angle: 50, curve: 0.4, lift: 0.3, thickness: 0.6, subCount: 4 },
      roots: { count: 0 }, bark: { type: 'smooth', color: '#75675a', moss: 0 },
      leaves: { type: 'round', count: 710, size: 0.16, colorA: '#47733a', colorB: '#7d9f4d', autumnA: '#d8b344', autumnB: '#a7862f', bloom: 0.6, bloomColor: '#b48fdb' },
      fruits: { type: 'flower', count: 40, size: 0.22, color: '#a98ad4' },
    }),
  ],
  juniper: [
    bush({
      name: 'Можжевельник', seed: 53,
      trunk: { height: 1.5, radius: 0.06, taper: 0.9, curve: 0.5, flare: 0.2, forks: 2, forkHeight: 0.08, forkAngle: 40 },
      branches: { levels: 2, count: 22, start: 0.05, shape: 'cone', length: 0.7, angle: 72, curve: 0.3, lift: 0.35, thickness: 0.6, subCount: 5, flat: 0.4 },
      roots: { count: 0 }, bark: { type: 'plates', color: '#6d5342', moss: 0 },
      leaves: { type: 'needle', count: 820, size: 0.16, colorA: '#2f5140', colorB: '#5d7f58', fluff: 0.7, glow: 0.25 },
    }),
  ],
  dry: [
    bush({
      name: 'Сухой куст', seed: 71,
      trunk: { height: 1, radius: 0.04, taper: 0.85, curve: 0.8, flare: 0.2, forks: 4, forkHeight: 0.05, forkAngle: 50 },
      branches: { levels: 3, count: 12, start: 0.1, shape: 'sphere', length: 0.7, angle: 58, curve: 0.8, lift: 0.2, thickness: 0.7, subCount: 3 },
      roots: { count: 0 }, bark: { type: 'smooth', color: '#9b8465', moss: 0 },
      leaves: { type: 'willow', count: 150, size: 0.08, colorA: '#97935a', colorB: '#b9ad71', bloom: 0 },
    }),
  ],
};

export function bushesOf(kind: BushKind): TreeParams[] {
  return kind === 'mixed' ? [BUSHES.leafy[0], BUSHES.leafy[1], BUSHES.flowering[0], BUSHES.juniper[0]] : BUSHES[kind];
}

/** Подлесок: гуще у деревьев и на опушках, реже на открытых местах. species указывает на номер куста. */
export function plantBushes(settings: ForestSettings, terrain: Terrain, trees: PlantedTree[], blocked: (x: number, z: number) => boolean): PlantedTree[] {
  const { flora, seed, terrain: t } = settings;
  const kinds = bushesOf(flora.bushKind).length;
  const out: PlantedTree[] = [];
  const want = Math.round((flora.bushes * t.size * t.size) / 42);
  const limit = Math.min(1400, want);
  if (limit <= 0) return out;
  const rng = new Rng(seed ^ 0x2545f491);
  const noise = new Noise2(seed + 311);
  const half = terrain.half * 0.985;
  for (let i = 0; i < limit * 3 && out.length < limit; i++) {
    // Каждый третий куст садится рядом с деревом.
    const host = i % 3 === 0 && trees.length ? trees[rng.int(trees.length)] : null;
    const a = rng.next() * Math.PI * 2;
    const d = rng.range(1.4, 5);
    let x = rng.range(-half, half);
    let z = rng.range(-half, half);
    const pick = rng.next();
    const size = rng.range(0.6, 1.35);
    const kind = Math.min(kinds - 1, Math.floor((noise.at(x / 26 + 9, z / 26) * 0.9 + 0.5 + (pick - 0.5) * 0.7) * kinds));
    if (host) {
      x = host.x + Math.cos(a) * d;
      z = host.z + Math.sin(a) * d;
    } else if (pick > smoothstep(-0.25, 0.35, noise.fbm(x / 30, z / 30, 2)) + 0.12) continue;
    if (Math.max(Math.abs(x), Math.abs(z)) > half || blocked(x, z)) continue;
    const y = terrain.heightAt(x, z);
    if (terrain.water !== null && y < terrain.water + 0.35) continue;
    if (terrain.flatness(x, z) < 0.78 || terrain.cover(2, x, z) > 0.45) continue;
    out.push({ species: Math.max(0, kind), x, y, z, scale: size, rot: a, tint: pick });
  }
  return out;
}

// ---------- мелкие растения ----------

/** Вершина: положение, цвет, доля перекраски цветком (0 стебель, 1 лепесток). */
class Sketch {
  readonly pos: number[] = [];
  readonly col: number[] = [];
  readonly nor: number[] = [];
  readonly tint: number[] = [];
  /** Собирать упрощённую форму для дальних растений. */
  static simple = false;

  tri(a: V3, b: V3, c: V3, ca: V3, cb: V3, cc: V3, tint = 0, n?: V3): this {
    this.pos.push(...a, ...b, ...c);
    this.col.push(...ca, ...cb, ...cc);
    this.tint.push(tint, tint, tint);
    const up: V3 = n ?? [0, 1, 0];
    this.nor.push(...up, ...up, ...up);
    return this;
  }

  quad(a: V3, b: V3, c: V3, d: V3, low: V3, high: V3, tint = 0, n?: V3): this {
    return this.tri(a, b, c, low, low, high, tint, n).tri(a, c, d, low, high, high, tint, n);
  }

  /** Изогнутая лента: лист папоротника, травинка, стебель. */
  ribbon(at: V3, dir: number, reach: number, height: number, width: number, low: V3, high: V3, parts = 3, arch = 1, tint = 0): this {
    if (Sketch.simple) parts = Math.min(parts, 2);
    const cos = Math.cos(dir);
    const sin = Math.sin(dir);
    const point = (t: number): V3 => [at[0] + cos * reach * t, at[1] + height * (arch * Math.sin(t * Math.PI * 0.62) + (1 - arch) * t), at[2] + sin * reach * t];
    for (let i = 0; i < parts; i++) {
      const t0 = i / parts;
      const t1 = (i + 1) / parts;
      const [p, q] = [point(t0), point(t1)];
      const w0 = width * Math.sin(Math.PI * Math.min(1, t0 * 0.75 + 0.25));
      const w1 = width * Math.sin(Math.PI * Math.min(1, t1 * 0.75 + 0.25));
      const c = (t: number): V3 => [low[0] + (high[0] - low[0]) * t, low[1] + (high[1] - low[1]) * t, low[2] + (high[2] - low[2]) * t];
      if (i === parts - 1) {
        // Кончик сходится в точку, второй треугольник там не нужен.
        this.tri([p[0] - sin * w0, p[1], p[2] + cos * w0], [p[0] + sin * w0, p[1], p[2] - cos * w0], q, c(t0), c(t0), c(t1), tint);
        break;
      }
      this.quad([p[0] - sin * w0, p[1], p[2] + cos * w0], [p[0] + sin * w0, p[1], p[2] - cos * w0], [q[0] + sin * w1, q[1], q[2] - cos * w1], [q[0] - sin * w1, q[1], q[2] + cos * w1], c(t0), c(t1), tint);
    }
    return this;
  }

  /** Тело вращения: шляпка гриба, рогоз, кактус. */
  lathe(at: V3, profile: [number, number][], sides: number, color: V3, tint = 0): this {
    if (Sketch.simple) sides = Math.max(3, Math.ceil(sides / 2));
    for (let i = 0; i < profile.length - 1; i++) {
      const [r0, y0] = profile[i];
      const [r1, y1] = profile[i + 1];
      for (let j = 0; j < sides; j++) {
        const a = (j / sides) * Math.PI * 2;
        const b = ((j + 1) / sides) * Math.PI * 2;
        const m = (a + b) / 2;
        const slope = Math.atan2(r0 - r1, y1 - y0);
        const n: V3 = [Math.cos(m) * Math.cos(slope), Math.sin(slope), Math.sin(m) * Math.cos(slope)];
        const v = (r: number, y: number, t: number): V3 => [at[0] + Math.cos(t) * r, at[1] + y, at[2] + Math.sin(t) * r];
        this.quad(v(r0, y0, b), v(r0, y0, a), v(r1, y1, a), v(r1, y1, b), color, color, tint, n);
      }
    }
    return this;
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('aTint', new THREE.Float32BufferAttribute(this.tint, 1));
    return mergeVertices(g);
  }
}

const STEM: V3 = [0.09, 0.17, 0.035];
const LEAF: V3 = [0.17, 0.3, 0.06];
const WHITE: V3 = [1, 1, 1];

function daisy(): Sketch {
  const s = new Sketch();
  for (let k = 0; k < 4; k++) {
    const a = k * 1.7;
    const x = Math.cos(a) * 0.13 * (k ? 1 : 0);
    const z = Math.sin(a) * 0.13 * (k ? 1 : 0);
    const h = 0.42 - k * 0.055;
    s.ribbon([x, 0, z], a, 0.05, h, 0.014, STEM, LEAF, 2, 0);
    const c: V3 = [x + Math.cos(a) * 0.05, h, z + Math.sin(a) * 0.05];
    const r = 0.095;
    for (let p = 0; p < 6; p++) {
      const t = (p / 6) * Math.PI * 2;
      const q: V3 = [c[0] + Math.cos(t) * r, c[1] + 0.03, c[2] + Math.sin(t) * r];
      const w: V3 = [c[0] + Math.cos(t + 0.75) * r, c[1] + 0.03, c[2] + Math.sin(t + 0.75) * r];
      s.tri(c, w, q, WHITE, WHITE, WHITE, 1);
    }
    s.lathe([c[0], c[1] + 0.012, c[2]], [[0.035, 0], [0.004, 0.03]], 4, [0.85, 0.5, 0.05]);
  }
  return s;
}

function tulip(): Sketch {
  const s = new Sketch();
  for (let k = 0; k < 3; k++) {
    const a = k * 2.2;
    const at: V3 = [Math.cos(a) * 0.1, 0, Math.sin(a) * 0.1];
    const h = 0.46 - k * 0.07;
    s.ribbon(at, a, 0.03, h, 0.014, STEM, LEAF, 2, 0).ribbon(at, a + 1.4, 0.14, 0.24, 0.035, STEM, LEAF, 2, 0.6);
    s.lathe([at[0] + Math.cos(a) * 0.03, h - 0.01, at[2] + Math.sin(a) * 0.03], [[0.015, 0], [0.062, 0.05], [0.05, 0.13]], 5, WHITE, 1);
  }
  return s;
}

function spike(): Sketch {
  const s = new Sketch();
  for (let k = 0; k < 3; k++) {
    const a = k * 2.1 + 0.4;
    const at: V3 = [Math.cos(a) * 0.09, 0, Math.sin(a) * 0.09];
    const h = 0.66 - k * 0.12;
    s.ribbon(at, a, 0.04, h, 0.012, STEM, LEAF, 2, 0).ribbon(at, a + 2, 0.18, 0.2, 0.03, STEM, LEAF, 2, 0.8);
    s.lathe([at[0] + Math.cos(a) * 0.03, h * 0.45, at[2] + Math.sin(a) * 0.03], [[0.02, 0], [0.055, h * 0.1], [0.045, h * 0.34], [0.006, h * 0.6]], 5, WHITE, 1);
  }
  return s;
}

function fern(): Sketch {
  const s = new Sketch();
  const rng = new Rng(12);
  for (let k = 0; k < 9; k++) {
    const a = (k / 9) * Math.PI * 2 + rng.signed() * 0.25;
    s.ribbon([0, 0, 0], a, rng.range(0.5, 0.75), rng.range(0.34, 0.6), 0.085, [0.05, 0.12, 0.03], [0.2, 0.36, 0.08], 4, 1);
  }
  return s;
}

function feather(): Sketch {
  const s = new Sketch();
  const rng = new Rng(8);
  for (let k = 0; k < 9; k++) {
    const a = rng.next() * 6.283;
    const r = rng.range(0.02, 0.14);
    const at: V3 = [Math.cos(a) * r, 0, Math.sin(a) * r];
    const h = rng.range(0.75, 1.2);
    s.ribbon(at, a, rng.range(0.12, 0.34), h, 0.02, [0.22, 0.24, 0.07], [0.55, 0.46, 0.2], 3, 0.25);
    if (k % 2 === 0) s.lathe([at[0] + Math.cos(a) * 0.12, h * 0.72, at[2] + Math.sin(a) * 0.12], [[0.01, 0], [0.038, 0.08], [0.005, 0.28]], 4, [0.72, 0.6, 0.32]);
  }
  return s;
}

function reed(): Sketch {
  const s = new Sketch();
  const rng = new Rng(31);
  for (let k = 0; k < 10; k++) {
    const a = rng.next() * 6.283;
    const r = rng.range(0.03, 0.26);
    const at: V3 = [Math.cos(a) * r, -0.3, Math.sin(a) * r];
    const h = rng.range(1.5, 2.3);
    s.ribbon(at, a, rng.range(0.08, 0.36), h, 0.026, [0.1, 0.15, 0.04], [0.32, 0.38, 0.12], 3, 0.15);
    if (k % 5 === 0) s.lathe([at[0], h * 0.8, at[2]], [[0.01, 0], [0.032, 0.02], [0.032, 0.2], [0.005, 0.26]], 5, [0.16, 0.08, 0.035]);
  }
  return s;
}

function mushroom(): Sketch {
  const s = new Sketch();
  for (let k = 0; k < 4; k++) {
    const a = k * 1.9;
    const m = 1 - k * 0.18;
    const at: V3 = [Math.cos(a) * 0.12 * (k ? 1 : 0), 0, Math.sin(a) * 0.12 * (k ? 1 : 0)];
    s.lathe(at, [[0.03 * m, 0], [0.022 * m, 0.15 * m]], 5, [0.78, 0.72, 0.6]);
    s.lathe([at[0], at[1] + 0.13 * m, at[2]], [[0.105 * m, 0], [0.085 * m, 0.05 * m], [0.004, 0.09 * m]], 7, WHITE, 1);
  }
  return s;
}

function lily(): Sketch {
  const s = new Sketch();
  for (let k = 0; k < 5; k++) {
    const a = k * 2.4;
    const r = k ? 0.42 + k * 0.05 : 0;
    const c: V3 = [Math.cos(a) * r, 0.02, Math.sin(a) * r];
    const size = 0.3 - k * 0.03;
    // Вырез у каждого листа смотрит в свою сторону.
    for (let p = 0; p < 7; p++) {
      const t0 = a + 0.25 + (p / 7) * 5.8;
      const t1 = a + 0.25 + ((p + 1) / 7) * 5.8;
      s.tri(c, [c[0] + Math.cos(t1) * size, 0.02, c[2] + Math.sin(t1) * size], [c[0] + Math.cos(t0) * size, 0.02, c[2] + Math.sin(t0) * size], [0.07, 0.17, 0.05], [0.14, 0.29, 0.08], [0.14, 0.29, 0.08]);
    }
    if (k === 1 || k === 3) s.lathe([c[0], 0.03, c[2]], [[0.02, 0], [0.11, 0.07], [0.07, 0.13]], 6, WHITE, 1);
  }
  return s;
}

function cactus(): Sketch {
  const s = new Sketch();
  const g: V3 = [0.12, 0.23, 0.1];
  const column = (at: V3, r: number, h: number) => s.lathe(at, [[r * 0.8, 0], [r, h * 0.15], [r, h * 0.85], [r * 0.6, h * 0.97], [0.01, h]], 8, g);
  column([0, -0.1, 0], 0.17, 2.3);
  for (const [a, y, h] of [[0.3, 0.8, 0.85], [3.3, 1.15, 0.65]] as const) {
    const out = 0.42;
    const [x, z] = [Math.cos(a) * out, Math.sin(a) * out];
    s.ribbon([0, y, 0], a, out, 0.02, 0.09, g, g, 2, 0);
    s.lathe([x * 0.55, y - 0.09, z * 0.55], [[0.02, 0], [0.12, 0.03], [0.12, 0.15], [0.02, 0.18]], 6, g);
    column([x, y - 0.08, z], 0.115, h);
  }
  s.lathe([0, 2.17, 0], [[0.02, 0], [0.07, 0.05], [0.03, 0.1]], 5, WHITE, 1);
  return s;
}

type PlantId = 'daisy' | 'tulip' | 'spike' | 'fern' | 'feather' | 'reed' | 'mushroom' | 'lily' | 'cactus';

/**
 * Поведение по сезонам: x насколько растение вянет осенью, y насколько прячется под снегом,
 * z желтеет ли осенью, w гибкость на ветру.
 */
const HABIT: Record<PlantId, { make: () => Sketch; room: number; habit: [number, number, number, number]; solid?: boolean }> = {
  daisy: { make: daisy, room: 9000, habit: [0.95, 1, 0.6, 1] },
  tulip: { make: tulip, room: 7000, habit: [1, 1, 0.6, 0.8] },
  spike: { make: spike, room: 7000, habit: [0.95, 1, 0.6, 1] },
  fern: { make: fern, room: 8000, habit: [0.1, 0.9, 1, 0.6] },
  feather: { make: feather, room: 16000, habit: [0, 0.35, 0.5, 1.5] },
  reed: { make: reed, room: 6000, habit: [0, 0.2, 0.9, 0.5] },
  mushroom: { make: mushroom, room: 1500, habit: [0, 1, 0, 0], solid: true },
  lily: { make: lily, room: 900, habit: [0.6, 1, 0.5, 0] },
  cactus: { make: cactus, room: 500, habit: [0, 0, 0, 0], solid: true },
};

function plantBatch(id: PlantId): CulledBatch {
  const { make, room, habit, solid } = HABIT[id];
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, windUniforms, climateUniforms, { uHabit: { value: new THREE.Vector4(...habit) } });
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\n${WIND_PARS}\nuniform vec4 uSeason;\nuniform vec4 uHabit;\nattribute float aTint;`)
      // Цвет экземпляра достаётся только лепесткам и шляпкам, зелень остаётся зелёной.
      .replace('#include <color_vertex>', /* glsl */ `
        vColor = vec4(color, 1.0);
        #ifdef USE_INSTANCING_COLOR
          vColor.rgb *= mix(vec3(0.8 + 0.4 * fract(instanceColor.r * 37.0)), instanceColor.rgb, aTint);
        #endif
        vColor.rgb = mix(vColor.rgb, dot(vColor.rgb, vec3(0.3, 0.6, 0.1)) * vec3(1.9, 1.15, 0.4), uSeason.x * uHabit.z * (1.0 - aTint));`)
      .replace('#include <begin_vertex>', /* glsl */ `#include <begin_vertex>
        {
          vec4 root = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          float power = uWind.z * windGust(root.xz) * uHabit.w;
          float t = beat(2.3) + dot(root.xz, vec2(0.9, 0.7));
          float bend = min(position.y * position.y, 2.0) * power * 0.55;
          vec3 push = vec3(uWind.x, 0.0, uWind.y) * (0.3 + 0.28 * sin(t)) + vec3(-uWind.y, 0.0, uWind.x) * 0.16 * uTurb * sin(t * 1.4);
          mat3 basis = mat3(instanceMatrix);
          transformed += transpose(basis) * push * bend / length(basis[0]);
          transformed *= max(0.0, 1.0 - uSeason.x * (1.0 - uSeason.w) * uHabit.x) * max(0.0, 1.0 - uSeason.w * uHabit.y);
        }`);
    if (!solid) s.fragmentShader = s.fragmentShader.replace('#include <normal_fragment_begin>', 'vec3 normal = normalize(vNormal);\nvec3 nonPerturbedNormal = normal;');
    injectSurface(s, { crown: true });
  };
  m.customProgramCacheKey = () => `flora-${solid ? 'solid' : 'leaf'}`;
  const mesh = new THREE.InstancedMesh(make().build(), m, room);
  mesh.receiveShadow = true;
  mesh.renderOrder = ORDER.plants;
  mesh.castShadow = id === 'cactus' || id === 'reed' || id === 'fern';
  Sketch.simple = true;
  const simple = make().build();
  Sketch.simple = false;
  return new CulledBatch(mesh, room, 10, mesh.castShadow ? 5 : 1.5, simple, 24);
}

/** Мелкие растения вокруг камеры. Место каждого зависит только от мира, поэтому при движении они не прыгают. */
export class Flora {
  readonly group = new THREE.Group();
  private readonly meshes = Object.fromEntries((Object.keys(HABIT) as PlantId[]).map((id) => [id, plantBatch(id)])) as Record<PlantId, CulledBatch>;

  /** Где сейчас растут цветы: сюда слетаются бабочки. */
  blooms: V3[] = [];

  constructor() {
    this.group.add(...Object.values(this.meshes).flatMap((b) => b.meshes));
  }

  get total(): number {
    return Object.values(this.meshes).reduce((n, m) => n + m.total, 0);
  }

  count(id: PlantId): number {
    return this.meshes[id].total;
  }

  private put(id: PlantId, x: number, y: number, z: number, scale: number, rot: number, c: V3): void {
    const cos = Math.cos(rot) * scale;
    const sin = Math.sin(rot) * scale;
    this.meshes[id].put([cos, 0, -sin, 0, 0, scale, 0, 0, sin, 0, cos, 0, x, y, z, 1], c);
  }

  private work: Generator<void> | null = null;

  /** Сажает всё сразу. */
  fill(...where: Parameters<Flora['plant']>): void {
    this.start(...where);
    this.advance(Infinity);
  }

  /** Начинает пересадку по частям: пока она идёт, на экране остаются прежние растения. */
  start(...where: Parameters<Flora['plant']>): void {
    this.work = this.plant(...where);
  }

  get busy(): boolean {
    return this.work !== null;
  }

  /** Сажает не дольше budget миллисекунд. */
  advance(budget: number): void {
    const stop = performance.now() + budget;
    while (this.work && !this.work.next().done) if (performance.now() >= stop) return;
    this.work = null;
  }

  private *plant(settings: ForestSettings, terrain: Terrain, cx: number, cz: number, reach: number, shade: (x: number, z: number) => number): Generator<void> {
    const { flora: f, seed } = settings;
    for (const m of Object.values(this.meshes)) m.clear();
    const blooms: V3[] = [];
    const petals = [hexToLinear(f.flowerA), hexToLinear(f.flowerB), [0.85, 0.5, 0.06] as V3];
    const caps: V3[] = [[0.55, 0.05, 0.03], [0.42, 0.2, 0.07], [0.62, 0.42, 0.16]];
    const noise = new Noise2(seed + 777);
    const step = 0.8;
    const n = Math.ceil(reach / step);
    const ci = Math.round(cx / step);
    const cj = Math.round(cz / step);
    const limit = terrain.half * 1.25;
    for (let j = -n; j <= n; j++) {
      for (let i = -n; i <= n; i++) {
        const rng = new Rng((Math.imul(ci + i, 40503761) ^ Math.imul(cj + j, 83492791) ^ seed) >>> 0);
        rng.next();
        const x = (ci + i + rng.next()) * step;
        const z = (cj + j + rng.next()) * step;
        if (Math.hypot(x - cx, z - cz) > reach || Math.abs(x) > limit || Math.abs(z) > limit) continue;
        const lot = rng.next();
        const other = rng.next();
        const rot = rng.next() * 6.283;
        const size = rng.range(0.75, 1.3);
        const y = terrain.heightAt(x, z);
        const wet = terrain.water === null ? 99 : y - terrain.water;
        if (wet < 0.45) {
          // Полоса у берега и мелководье.
          const patch = smoothstep(-0.15, 0.3, noise.at(x / 9, z / 9));
          if (wet > -0.55 && lot < f.reeds * patch * 0.5) this.put('reed', x, y, z, size * 0.95, rot, WHITE);
          else if (wet < -0.35 && wet > -2.6 && lot > 1 - f.lilies * 0.2 * smoothstep(0.02, 0.35, noise.at(x / 12 + 40, z / 12))) this.put('lily', x, terrain.water!, z, size * 1.3, rot, petals[other < 0.7 ? 0 : 1]);
          continue;
        }
        if (terrain.flatness(x, z) < 0.76) continue;
        const stone = terrain.cover(2, x, z);
        const sand = terrain.cover(3, x, z);
        const green = terrain.cover(0, x, z);
        if (sand + terrain.cover(1, x, z) > 0.4 && lot < f.cacti * 0.05) {
          this.put('cactus', x, y, z, size * (0.55 + other * 0.75), rot, petals[1]);
          continue;
        }
        if (stone > 0.4 || green < 0.3) {
          if (sand > 0.3 && lot < f.tallGrass * 0.12) this.put('feather', x, y, z, size * 0.7, rot, WHITE);
          continue;
        }
        const dark = shade(x, z);
        const bloom = smoothstep(0.02, 0.42, noise.fbm(x / 11, z / 11, 2) + 0.1);
        const meadow = smoothstep(0.05, 0.4, noise.at(x / 17 - 30, z / 17));
        const wood = smoothstep(0.98, 0.76, dark);
        if (lot < f.ferns * 0.42 * wood * smoothstep(-0.2, 0.3, noise.at(x / 8 + 60, z / 8))) this.put('fern', x, y, z, size * 0.95, rot, WHITE);
        else if (lot > 1 - f.mushrooms * 0.055 * (0.15 + wood)) this.put('mushroom', x, y, z, size * 1.15, rot, caps[Math.floor(other * 3)]);
        else if (lot < f.flowers * 0.95 * bloom * (0.35 + 0.65 * smoothstep(0.6, 0.95, dark))) {
          // На каждой поляне преобладает один вид и один цвет.
          const zone = noise.at(x / 24 + 90, z / 24) + (other - 0.5) * 0.35;
          const id: PlantId = zone < -0.12 ? 'spike' : zone < 0.16 ? 'daisy' : 'tulip';
          const tone = petals[zone < -0.12 ? 1 : other < 0.68 ? 0 : other < 0.88 ? 1 : 2];
          this.put(id, x, y, z, size * 1.1, rot, tone);
          blooms.push([x, y, z]);
        } else if (lot < f.tallGrass * 0.75 * meadow) this.put('feather', x, y, z, size * 0.8, rot, WHITE);
      }
      yield;
    }
    // Все виды меняются в одном кадре, иначе цветок и трава на миг стояли бы на одном месте.
    for (const m of Object.values(this.meshes)) m.seal();
    this.blooms = blooms;
  }

  cull(view: View): void {
    for (const m of Object.values(this.meshes)) m.cull(view);
  }
}
