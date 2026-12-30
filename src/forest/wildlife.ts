import * as THREE from 'three';
import { clamp, lerp, Rng, smoothstep } from '../core/random';
import { climateUniforms, injectSurface } from '../render/climate';
import type { View } from '../render/culling';
import type { V3 } from '../tree/skeleton';
import type { PlantedTree } from './planting';
import type { Terrain } from './terrain';
import type { ForestSettings } from './types';

/**
 * Части тела подвижны в шейдере. aPart: x вид части (0 тело, 1 нога, 2 голова с шеей, 3 крыло),
 * y фаза ноги или сторона крыла; aPivot: точка, вокруг которой часть вращается.
 */
class Body {
  private readonly pos: number[] = [];
  private readonly nor: number[] = [];
  private readonly col: number[] = [];
  private readonly part: number[] = [];
  private readonly pivot: number[] = [];

  /** Брусок между двумя точками: квадратное сечение a в начале и b в конце. */
  bar(from: V3, to: V3, a: [number, number], b: [number, number], color: V3, part: [number, number] = [0, 0], pivot: V3 = [0, 0, 0]): this {
    const dir = new THREE.Vector3(to[0] - from[0], to[1] - from[1], to[2] - from[2]).normalize();
    const side = new THREE.Vector3(0, 0, 1);
    if (Math.abs(dir.z) > 0.9) side.set(1, 0, 0);
    const up = new THREE.Vector3().crossVectors(side, dir).normalize();
    side.crossVectors(dir, up);
    const at = (p: V3, w: number, h: number, i: number, j: number): V3 => [
      p[0] + side.x * w * i + up.x * h * j, p[1] + side.y * w * i + up.y * h * j, p[2] + side.z * w * i + up.z * h * j];
    const c = [-1, 1, 1, -1].map((i, k) => [at(from, a[0], a[1], i, k < 2 ? -1 : 1), at(to, b[0], b[1], i, k < 2 ? -1 : 1)]);
    const middle = new THREE.Vector3(from[0] + to[0], from[1] + to[1], from[2] + to[2]).multiplyScalar(0.5);
    // Все грани обязаны смотреть наружу, иначе зверь отбрасывает полосатую тень сам на себя.
    const face = (p: V3, q: V3, r: V3, s: V3) => {
      const n = new THREE.Vector3(q[0] - p[0], q[1] - p[1], q[2] - p[2]).cross(new THREE.Vector3(r[0] - p[0], r[1] - p[1], r[2] - p[2]));
      if (n.dot(new THREE.Vector3(...p).sub(middle)) < 0) this.quad(s, r, q, p, color, part, pivot);
      else this.quad(p, q, r, s, color, part, pivot);
    };
    for (let k = 0; k < 4; k++) face(c[k][0], c[(k + 1) % 4][0], c[(k + 1) % 4][1], c[k][1]);
    face(c[3][0], c[2][0], c[1][0], c[0][0]);
    face(c[0][1], c[1][1], c[2][1], c[3][1]);
    return this;
  }

  quad(a: V3, b: V3, c: V3, d: V3, color: V3, part: [number, number], pivot: V3): this {
    return this.tri(a, b, c, color, part, pivot).tri(a, c, d, color, part, pivot);
  }

  tri(a: V3, b: V3, c: V3, color: V3, part: [number, number], pivot: V3): this {
    const n = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).cross(new THREE.Vector3(c[0] - a[0], c[1] - a[1], c[2] - a[2])).normalize();
    for (const p of [a, b, c]) {
      this.pos.push(...p);
      this.nor.push(n.x, n.y, n.z);
      this.col.push(...color);
      this.part.push(...part);
      this.pivot.push(...pivot);
    }
    return this;
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    for (const [name, data, size] of [['position', this.pos, 3], ['normal', this.nor, 3], ['color', this.col, 3], ['aPart', this.part, 2], ['aPivot', this.pivot, 3]] as const) {
      g.setAttribute(name, new THREE.Float32BufferAttribute(data, size));
    }
    return g;
  }
}

// Все звери смотрят вдоль +X.
const LEGS: [number, number, number][] = [[0.42, 0.13, 0], [0.42, -0.13, Math.PI], [-0.42, 0.13, Math.PI], [-0.42, -0.13, 0]];

function deer(antlers: boolean): THREE.BufferGeometry {
  const coat: V3 = [0.36, 0.19, 0.085];
  const dark: V3 = [0.13, 0.075, 0.04];
  const pale: V3 = [0.68, 0.56, 0.42];
  const horn: V3 = [0.5, 0.4, 0.27];
  const b = new Body();
  b.bar([-0.58, 0.98, 0], [0.55, 1.02, 0], [0.17, 0.2], [0.16, 0.23], coat);
  b.bar([-0.5, 0.82, 0], [0.4, 0.82, 0], [0.12, 0.05], [0.12, 0.06], pale);
  b.bar([-0.58, 1.1, 0], [-0.7, 0.92, 0], [0.06, 0.05], [0.03, 0.03], pale);
  for (const [x, z, ph] of LEGS) {
    b.bar([x, 0.88, z], [x, 0.45, z], [0.05, 0.08], [0.032, 0.04], coat, [1, ph], [x, 0.9, z]);
    b.bar([x, 0.45, z], [x, 0, z], [0.03, 0.035], [0.03, 0.035], dark, [1, ph], [x, 0.9, z]);
  }
  const neck: V3 = [0.46, 1.08, 0];
  b.bar(neck, [0.82, 1.56, 0], [0.085, 0.13], [0.06, 0.08], coat, [2, 0], neck);
  b.bar([0.76, 1.6, 0], [1.12, 1.52, 0], [0.075, 0.085], [0.04, 0.045], coat, [2, 0], neck);
  b.bar([1.1, 1.525, 0], [1.15, 1.51, 0], [0.042, 0.047], [0.03, 0.03], dark, [2, 0], neck);
  for (const s of [-1, 1]) {
    b.bar([0.8, 1.66, s * 0.06], [0.74, 1.78, s * 0.2], [0.035, 0.02], [0.012, 0.01], coat, [2, 0], neck);
    if (!antlers) continue;
    b.bar([0.82, 1.68, s * 0.04], [0.7, 2.0, s * 0.2], [0.018, 0.018], [0.014, 0.014], horn, [2, 0], neck);
    b.bar([0.7, 2.0, s * 0.2], [0.82, 2.28, s * 0.3], [0.014, 0.014], [0.006, 0.006], horn, [2, 0], neck);
    b.bar([0.76, 1.84, s * 0.12], [0.98, 2.0, s * 0.17], [0.013, 0.013], [0.005, 0.005], horn, [2, 0], neck);
    b.bar([0.7, 2.0, s * 0.2], [0.52, 2.2, s * 0.27], [0.013, 0.013], [0.005, 0.005], horn, [2, 0], neck);
  }
  return b.build();
}

function hare(): THREE.BufferGeometry {
  const coat: V3 = [0.42, 0.31, 0.2];
  const pale: V3 = [0.8, 0.76, 0.7];
  const b = new Body();
  b.bar([-0.2, 0.17, 0], [0.12, 0.19, 0], [0.09, 0.11], [0.075, 0.08], coat);
  b.bar([-0.2, 0.22, 0], [-0.27, 0.25, 0], [0.04, 0.04], [0.025, 0.025], pale);
  for (const [x, z, ph] of LEGS) b.bar([x * 0.32, 0.14, z * 0.45], [x * 0.32 + 0.04, 0, z * 0.45], [0.025, 0.035], [0.02, 0.03], coat, [1, ph * 0.2], [x * 0.32, 0.15, z * 0.45]);
  const neck: V3 = [0.1, 0.2, 0];
  b.bar([0.1, 0.27, 0], [0.28, 0.27, 0], [0.055, 0.065], [0.035, 0.04], coat, [2, 0], neck);
  for (const s of [-1, 1]) b.bar([0.13, 0.32, s * 0.03], [0.06, 0.55, s * 0.05], [0.022, 0.012], [0.012, 0.008], coat, [2, 0], neck);
  return b.build();
}

function duck(): THREE.BufferGeometry {
  const b = new Body();
  const neck: V3 = [0.12, 0.14, 0];
  b.bar([-0.24, 0.1, 0], [0.18, 0.09, 0], [0.07, 0.06], [0.09, 0.08], [0.42, 0.38, 0.33]);
  b.bar([-0.24, 0.12, 0], [-0.36, 0.18, 0], [0.05, 0.035], [0.02, 0.015], [0.08, 0.07, 0.06]);
  b.bar([0.14, 0.14, 0], [0.2, 0.3, 0], [0.045, 0.045], [0.04, 0.04], [0.02, 0.16, 0.09], [2, 0], neck);
  b.bar([0.15, 0.33, 0], [0.28, 0.32, 0], [0.05, 0.055], [0.035, 0.04], [0.02, 0.19, 0.1], [2, 0], neck);
  b.bar([0.28, 0.315, 0], [0.37, 0.3, 0], [0.03, 0.014], [0.03, 0.01], [0.85, 0.5, 0.06], [2, 0], neck);
  return b.build();
}

function bird(): THREE.BufferGeometry {
  const c: V3 = [0.05, 0.05, 0.06];
  const b = new Body();
  b.bar([-0.28, 0, 0], [0.2, 0, 0], [0.03, 0.03], [0.055, 0.055], c);
  b.bar([0.2, 0.02, 0], [0.33, 0, 0], [0.045, 0.045], [0.01, 0.01], c);
  b.tri([-0.24, 0.01, 0], [-0.46, 0.01, 0.1], [-0.46, 0.01, -0.1], c, [0, 0], [0, 0, 0]);
  for (const s of [-1, 1]) {
    b.quad([0.14, 0.03, s * 0.04], [-0.12, 0.03, s * 0.04], [-0.1, 0.03, s * 0.42], [0.14, 0.03, s * 0.42], c, [3, s], [0, 0.03, s * 0.04]);
    b.tri([0.14, 0.03, s * 0.42], [-0.1, 0.03, s * 0.42], [-0.12, 0.03, s * 0.88], c, [3, s * 1.5], [0, 0.03, s * 0.04]);
  }
  return b.build();
}

function butterfly(): THREE.BufferGeometry {
  const b = new Body();
  b.bar([-0.06, 0, 0], [0.06, 0, 0], [0.008, 0.008], [0.008, 0.008], [0.05, 0.04, 0.03]);
  for (const s of [-1, 1]) {
    b.quad([0.03, 0, 0], [0.09, 0, s * 0.13], [0, 0, s * 0.14], [-0.01, 0, 0], [1, 1, 1], [3, s], [0, 0, 0]);
    b.quad([0, 0, 0], [-0.01, 0, s * 0.1], [-0.09, 0, s * 0.08], [-0.04, 0, 0], [0.8, 0.8, 0.8], [3, s], [0, 0, 0]);
  }
  return b.build();
}

/** Экземпляры одного вида. Поза каждого лежит в aPose: фаза шага, размах, наклон головы, взмах крыльев. */
class Herd {
  readonly mesh: THREE.InstancedMesh;
  private readonly pose: THREE.InstancedBufferAttribute;
  private readonly e = new THREE.Euler(0, 0, 0, 'YZX');
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly m = new THREE.Matrix4();

  constructor(geometry: THREE.BufferGeometry, readonly room: number, options: { shadow?: boolean; glow?: boolean } = {}) {
    this.pose = new THREE.InstancedBufferAttribute(new Float32Array(room * 4), 4);
    geometry.setAttribute('aPose', this.pose);
    const material = options.glow
      ? new THREE.MeshBasicMaterial({ vertexColors: true })
      : new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: options.shadow ? THREE.FrontSide : THREE.DoubleSide });
    const bend = (s: THREE.WebGLProgramParametersWithUniforms) => {
      s.vertexShader = s.vertexShader
        .replace('#include <common>', `#include <common>
          attribute vec2 aPart; attribute vec3 aPivot; attribute vec4 aPose;
          vec3 limb(vec3 v) {
            if (aPart.x > 2.5) { float a = aPose.w * aPart.y; return vec3(v.x, v.y * cos(a) + v.z * sin(a), v.z * cos(a) - v.y * sin(a)); }
            float a = aPart.x > 1.5 ? -aPose.z : aPart.x > 0.5 ? aPose.y * sin(aPose.x + aPart.y) : 0.0;
            return vec3(v.x * cos(a) - v.y * sin(a), v.y * cos(a) + v.x * sin(a), v.z);
          }`)
        .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nobjectNormal = limb(objectNormal);')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed = aPivot + limb(transformed - aPivot);');
    };
    material.onBeforeCompile = (s) => {
      bend(s);
      if (!options.glow) injectSurface(s, { crown: true, bare: true });
    };
    material.customProgramCacheKey = () => (options.glow ? 'glow' : 'beast');
    this.mesh = new THREE.InstancedMesh(geometry, material, room);
    this.mesh.setColorAt(0, new THREE.Color(1, 1, 1));
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = options.shadow ?? false;
    this.mesh.receiveShadow = !options.glow;
    const depth = new THREE.MeshDepthMaterial({ side: THREE.BackSide });
    depth.onBeforeCompile = bend;
    depth.customProgramCacheKey = () => 'beast-depth';
    this.mesh.customDepthMaterial = depth;
  }

  private view: View | null = null;

  /** Без view рисуются все: так удобнее в тестах. */
  begin(view: View | null = null): void {
    this.view = view;
    this.mesh.count = 0;
  }

  put(x: number, y: number, z: number, yaw: number, pitch: number, roll: number, scale: number, color: V3, pose: [number, number, number, number]): void {
    const n = this.mesh.count;
    if (n >= this.room || scale <= 0.001) return;
    // Живёт зверь и за кадром, но рисовать его там незачем, если в кадр не падает его тень.
    if (this.view && !(this.mesh.castShadow ? this.view.cast(x, y, z, 3) : this.view.sphere(x, y, z, 2))) return;
    this.m.compose(this.p.set(x, y, z), this.q.setFromEuler(this.e.set(roll, yaw, pitch)), this.s.setScalar(scale));
    this.m.toArray(this.mesh.instanceMatrix.array, n * 16);
    (this.mesh.instanceColor!.array as Float32Array).set(color, n * 3);
    (this.pose.array as Float32Array).set(pose, n * 4);
    this.mesh.count++;
  }

  end(): void {
    this.mesh.visible = this.mesh.count > 0;
    if (!this.mesh.visible) return;
    this.mesh.instanceMatrix.needsUpdate = this.mesh.instanceColor!.needsUpdate = this.pose.needsUpdate = true;
  }
}

type Kind = 'stag' | 'doe' | 'hare';
interface Beast { kind: Kind; x: number; z: number; yaw: number; goal: [number, number]; pace: number; wait: number; step: number; head: number; size: number; tint: number; group: number }
interface Flock { cx: number; cz: number; tx: number; tz: number; h: number; turn: number; size: number; seed: number; soar: boolean }
interface Swimmer { x: number; z: number; yaw: number; turn: number; seed: number }

const RUN = { stag: 9, doe: 9, hare: 7 };
const WALK = { stag: 1.1, doe: 1.1, hare: 1.3 };
const TAU = Math.PI * 2;
const turnTo = (from: number, to: number, most: number): number => {
  const d = ((((to - from) % TAU) + Math.PI * 3) % TAU) - Math.PI;
  return from + clamp(d, -most, most);
};

/** Обитатели леса. Живут только на экране: в сохранение попадают лишь настройки их числа. */
export class Wildlife {
  readonly group = new THREE.Group();
  private readonly herds = {
    stag: new Herd(deer(true), 24, { shadow: true }), doe: new Herd(deer(false), 60, { shadow: true }), hare: new Herd(hare(), 60, { shadow: true }),
    duck: new Herd(duck(), 40, { shadow: true }), bird: new Herd(bird(), 220), butterfly: new Herd(butterfly(), 260),
    firefly: new Herd(new Body().bar([-0.03, 0, 0], [0.03, 0, 0], [0.03, 0.03], [0.03, 0.03], [1, 1, 1]).build(), 160, { glow: true }),
  };
  /** Насколько волна приподняла воду: утки качаются вместе с ней. */
  lift: (x: number, z: number) => number = () => 0;
  /** Радиус вокруг середины, куда звери не заходят: там главное дерево. */
  core = 0;
  beasts: Beast[] = [];
  private flocks: Flock[] = [];
  ducks: Swimmer[] = [];
  private terrain: Terrain | null = null;
  private settings: ForestSettings | null = null;
  private trees = new Map<number, PlantedTree[]>();
  private time = 0;
  private key = '';

  constructor() {
    this.group.add(...Object.values(this.herds).map((h) => h.mesh));
  }

  get birds(): number {
    return this.herds.bird.mesh.count;
  }

  count(kind: keyof Wildlife['herds']): number {
    return this.herds[kind].mesh.count;
  }

  private cell(x: number, z: number): number {
    return (Math.floor(x / 6) + 500) * 1000 + Math.floor(z / 6) + 500;
  }

  /** Можно ли здесь стоять: суша, не обрыв, не внутри ствола. */
  walkable(x: number, z: number): boolean {
    const t = this.terrain!;
    if (Math.max(Math.abs(x), Math.abs(z)) > t.half * 0.97) return false;
    if (t.water !== null && t.heightAt(x, z) < t.water + 0.25) return false;
    if (t.flatness(x, z) < 0.8 || Math.hypot(x, z) < this.core) return false;
    return !(this.trees.get(this.cell(x, z)) ?? []).some((p) => (p.x - x) ** 2 + (p.z - z) ** 2 < 1.4);
  }

  private clear(x: number, z: number, gx: number, gz: number): boolean {
    const n = Math.max(1, Math.ceil(Math.hypot(gx - x, gz - z) / 1.5));
    for (let i = 1; i <= n; i++) if (!this.walkable(lerp(x, gx, i / n), lerp(z, gz, i / n))) return false;
    return true;
  }

  /** Расселяет обитателей. Если ни число, ни земля не менялись, звери продолжают свои дела. */
  settle(settings: ForestSettings, terrain: Terrain, trees: PlantedTree[]): void {
    this.settings = settings;
    this.terrain = terrain;
    this.trees.clear();
    for (const t of trees) {
      const k = this.cell(t.x, t.z);
      const list = this.trees.get(k);
      if (list) list.push(t);
      else this.trees.set(k, [t]);
    }
    const { life, seed, terrain: relief } = settings;
    const key = JSON.stringify([life, seed, relief.size, relief.kind, relief.relief, relief.scale, relief.water]);
    if (key === this.key) {
      this.beasts = this.beasts.filter((b) => this.walkable(b.x, b.z));
      return;
    }
    this.key = key;
    const rng = new Rng(seed ^ 0x6a09e667);
    const half = terrain.half;
    const area = (relief.size / 170) ** 2;
    this.beasts = [];
    const release = (kind: Kind, x: number, z: number, group: number) => {
      for (let i = 0; i < 12; i++) {
        const px = x + rng.signed() * (3 + i);
        const pz = z + rng.signed() * (3 + i);
        if (!this.walkable(px, pz)) continue;
        this.beasts.push({ kind, x: px, z: pz, yaw: rng.next() * TAU, goal: [px, pz], pace: 0, wait: rng.range(1, 8), step: rng.next() * TAU, head: 0, size: rng.range(0.88, 1.12), tint: rng.range(0.8, 1.2), group });
        return;
      }
    };
    const groups = Math.round(life.animals * 5 * Math.min(2.5, area));
    for (let g = 0; g < groups; g++) {
      const [x, z] = [rng.signed() * half * 0.8, rng.signed() * half * 0.8];
      release('stag', x, z, g);
      for (let i = 2 + rng.int(4); i > 0; i--) release('doe', x, z, g);
    }
    for (let i = Math.round(life.animals * 16 * Math.min(2.5, area)); i > 0; i--) release('hare', rng.signed() * half * 0.9, rng.signed() * half * 0.9, -1);

    this.ducks = [];
    if (terrain.water !== null) {
      for (let i = 0; i < 500 && this.ducks.length < life.animals * 18; i++) {
        const x = rng.signed() * half * 0.95;
        const z = rng.signed() * half * 0.95;
        if (!this.deep(x, z)) continue;
        for (let k = 0; k < 3; k++) {
          const [px, pz] = [x + rng.signed() * 2, z + rng.signed() * 2];
          if (this.deep(px, pz)) this.ducks.push({ x: px, z: pz, yaw: rng.next() * TAU, turn: 0, seed: rng.next() * 100 });
        }
      }
    }

    this.flocks = Array.from({ length: Math.ceil(life.birds * 7) }, (_, i) => ({
      cx: rng.signed() * half, cz: rng.signed() * half, tx: rng.signed() * half * 1.4, tz: rng.signed() * half * 1.4,
      h: i % 3 === 2 ? rng.range(55, 85) : rng.range(27, 44), turn: rng.next() * TAU, size: i % 3 === 2 ? 1 + rng.int(2) : 7 + rng.int(14), seed: rng.next() * 100, soar: i % 3 === 2,
    }));
  }

  private deep(x: number, z: number): boolean {
    const t = this.terrain!;
    return t.water !== null && Math.max(Math.abs(x), Math.abs(z)) < t.half * 1.1 && t.heightAt(x, z) < t.water - 0.35;
  }

  /** eye: камера, focus: куда она смотрит. flowers: где сейчас растут цветы, night: ночь ли на дворе. */
  update(dt: number, eye: THREE.Vector3, focus: THREE.Vector3, flowers: V3[], night: boolean, wind: THREE.Vector2, view: View | null = null): void {
    if (!this.terrain || !this.settings) return;
    this.time += dt;
    const season = climateUniforms.uSeason.value;
    const calm = 1 - Math.min(1, climateUniforms.uWet.value * 1.5);
    for (const h of Object.values(this.herds)) h.begin(view);
    for (const b of this.beasts) this.walk(b, dt, eye);
    if (season.w < 0.45) for (const d of this.ducks) this.swim(d, dt);
    this.flock(dt, night ? 0 : 0.35 + 0.65 * calm, wind);
    const warm = smoothstep(0.5, 0.1, season.w) * (1 - 0.8 * season.x) * calm;
    this.insects(focus, flowers, night, warm);
    for (const h of Object.values(this.herds)) h.end();
  }

  private walk(b: Beast, dt: number, eye: THREE.Vector3): void {
    const t = this.terrain!;
    const y = t.heightAt(b.x, b.z);
    const [ex, ez] = [b.x - eye.x, b.z - eye.z];
    const fear = b.kind === 'hare' ? 7 : 11;
    const near = Math.hypot(ex, ez, y - eye.y);
    const deerish = b.kind !== 'hare';
    if (near < fear && b.pace < 3) {
      // Подошли слишком близко: убегает прочь по первому свободному направлению.
      const away = Math.atan2(ez, ex);
      for (const turn of [0, 0.5, -0.5, 1, -1, 1.6, -1.6]) {
        const goal: [number, number] = [b.x + Math.cos(away + turn) * 24, b.z + Math.sin(away + turn) * 24];
        if (!this.clear(b.x, b.z, ...goal)) continue;
        b.goal = goal;
        b.pace = RUN[b.kind];
        break;
      }
    }
    const [dx, dz] = [b.goal[0] - b.x, b.goal[1] - b.z];
    const left = Math.hypot(dx, dz);
    if (b.pace > 0 && left > 0.4) {
      b.yaw = turnTo(b.yaw, Math.atan2(-dz, dx), dt * (b.pace > 3 ? 6 : 2.2));
      const go = Math.min(left, b.pace * dt);
      const x = b.x + Math.cos(b.yaw) * go;
      const z = b.z - Math.sin(b.yaw) * go;
      if (this.walkable(x, z)) [b.x, b.z] = [x, z];
      else if (this.walkable(b.x + (dx / left) * go, b.z + (dz / left) * go)) {
        b.x += (dx / left) * go;
        b.z += (dz / left) * go;
      } else b.pace = 0;
      b.step += dt * (deerish ? (b.pace > 3 ? 13 : 5.2) : 11);
    } else {
      if (b.pace > 0) b.wait = 2 + Math.random() * 9;
      b.pace = 0;
      b.wait -= dt;
      if (b.wait < 0) {
        // Стадо держится вместе: новая цель выбирается рядом с сородичем.
        const kin = this.beasts.filter((o) => o.group === b.group && o !== b);
        const mate = b.group >= 0 && kin.length ? kin[Math.floor(Math.random() * kin.length)] : b;
        const a = Math.random() * TAU;
        const r = 3 + Math.random() * 9;
        const goal: [number, number] = [mate.x + Math.cos(a) * r, mate.z + Math.sin(a) * r];
        b.wait = 1;
        if (this.clear(b.x, b.z, ...goal)) {
          b.goal = goal;
          b.pace = WALK[b.kind];
        }
      }
    }
    const moving = b.pace > 0;
    // Стоя, зверь то щиплет траву, то поднимает голову и осматривается.
    const graze = !moving && Math.sin(this.time * 0.35 + b.tint * 40) > -0.2 ? (deerish ? 1.75 : 0.5) : 0;
    b.head += (graze - b.head) * Math.min(1, dt * 2.5);
    const hop = b.kind === 'hare' && moving ? Math.abs(Math.sin(b.step * 0.5)) * 0.16 : b.pace > 3 ? Math.abs(Math.sin(b.step * 0.5)) * 0.18 : 0;
    const ahead = t.heightAt(b.x + Math.cos(b.yaw) * 0.6, b.z - Math.sin(b.yaw) * 0.6);
    const chew = b.head > 0.3 ? Math.sin(this.time * 6 + b.tint * 9) * 0.04 : 0;
    this.herds[b.kind].put(b.x, t.heightAt(b.x, b.z) + hop - 0.02, b.z, b.yaw, clamp(Math.atan2(ahead - y, 0.6), -0.5, 0.5) * 0.8, 0, b.size * (deerish ? 1 : 1.25), [b.tint, b.tint, b.tint],
      [b.step, moving ? (b.pace > 3 ? 0.85 : 0.42) : 0, b.head + chew, 0]);
  }

  private swim(d: Swimmer, dt: number): void {
    const t = this.time;
    d.turn = Math.sin(t * 0.23 + d.seed) * 0.5;
    const speed = 0.25 + 0.2 * Math.sin(t * 0.31 + d.seed * 3);
    const [x, z] = [d.x + Math.cos(d.yaw) * speed * dt, d.z - Math.sin(d.yaw) * speed * dt];
    // У берега поворачивает заранее.
    if (this.deep(x + Math.cos(d.yaw) * 1.2, z - Math.sin(d.yaw) * 1.2)) {
      [d.x, d.z] = [x, z];
      d.yaw += d.turn * dt * 0.6;
    } else d.yaw += dt * 1.3;
    const dive = Math.sin(t * 0.19 + d.seed * 7) > 0.93 ? 1.6 : 0;
    this.herds.duck.put(d.x, this.terrain!.water! + this.lift(d.x, d.z) - 0.03 + Math.sin(t * 1.7 + d.seed) * 0.015, d.z, d.yaw, 0, Math.sin(t * 1.3 + d.seed) * 0.04, 1.25, [1, 1, 1], [0, 0, dive, 0]);
  }

  private flock(dt: number, share: number, wind: THREE.Vector2): void {
    const t = this.terrain!;
    const time = this.time;
    this.flocks.forEach((f, i) => {
      if (i >= Math.ceil(this.flocks.length * share)) return;
      const [dx, dz] = [f.tx - f.cx, f.tz - f.cz];
      if (Math.hypot(dx, dz) < 12) {
        f.tx = (Math.random() * 2 - 1) * t.half * 1.4;
        f.tz = (Math.random() * 2 - 1) * t.half * 1.4;
      }
      f.turn = turnTo(f.turn, Math.atan2(-dz, dx) + (f.soar ? 1.2 : Math.sin(time * 0.3 + f.seed) * 0.5), dt * (f.soar ? 0.35 : 0.6));
      // Белые стаи видны на фоне леса, тёмные на фоне неба.
      const plumage: V3 = !f.soar && i % 2 === 0 ? [15, 15, 13] : [1, 1, 1];
      const speed = f.soar ? 7 : 9.5;
      f.cx = clamp(f.cx + (Math.cos(f.turn) * speed + wind.x * 0.6) * dt, -t.half * 2, t.half * 2);
      f.cz = clamp(f.cz + (-Math.sin(f.turn) * speed + wind.y * 0.6) * dt, -t.half * 2, t.half * 2);
      for (let k = 0; k < f.size; k++) {
        const a = f.seed + k * 2.399;
        const r = f.soar ? k * 9 : 2 * Math.sqrt(k + 0.5);
        const x = f.cx + Math.cos(a + time * 0.11) * r + Math.sin(time * 0.7 + a * 3) * 0.9;
        const z = f.cz + Math.sin(a + time * 0.11) * r + Math.cos(time * 0.6 + a * 5) * 0.9;
        const floor = Math.max(t.heightAt(f.cx, f.cz), t.water ?? -1e9, t.heightAt(x, z) - 6);
        const y = floor + f.h + Math.sin(time * 0.5 + a * 2) * 1.6 + Math.sin(time * 0.17 + f.seed) * 5;
        // Мелкие птицы машут сериями и планируют, крупные почти не машут.
        const burst = f.soar ? smoothstep(0.86, 1, Math.sin(time * 0.4 + a)) : smoothstep(-0.5, 0.2, Math.sin(time * 0.9 + a * 1.7));
        const flap = Math.sin(time * (f.soar ? 7 : 15) + a * 4) * 0.62 * burst - 0.12;
        this.herds.bird.put(x, y, z, f.turn, 0, f.soar ? 0.3 : Math.sin(time * 0.4 + a) * 0.15, f.soar ? 2.3 : 1.35, plumage, [0, 0, 0, flap]);
      }
    });
  }

  private insects(focus: THREE.Vector3, flowers: V3[], night: boolean, warm: number): void {
    const { insects } = this.settings!.life;
    const t = this.terrain!;
    const time = this.time;
    if (!night && flowers.length) {
      const wings: V3[] = [[1, 0.42, 0.05], [0.95, 0.9, 0.55], [0.25, 0.42, 1], [0.95, 0.95, 0.95]];
      const share = insects * warm * 0.4;
      for (const [fx, fy, fz] of flowers) {
        // Хозяин бабочки это цветок: выбор зависит от его места, поэтому при движении камеры бабочки не прыгают.
        const lot = Math.abs(Math.sin(fx * 12.9898 + fz * 78.233) * 43758.5453) % 1;
        if (lot >= share) continue;
        const id = lot * 6000;
        const rest = smoothstep(0.55, 0.9, Math.sin(time * 0.37 + id));
        const roam = (1 - rest) * 1.5;
        const at = (k: number): [number, number] => [
          fx + (Math.sin(k * 0.83 + id) + Math.sin(k * 2.3 + id * 1.7) * 0.4) * roam, fz + (Math.cos(k * 0.67 + id * 1.3) + Math.cos(k * 2.7 + id) * 0.4) * roam];
        const [x, z] = at(time);
        const [nx, nz] = at(time + 0.1);
        const y = Math.max(t.heightAt(x, z), fy) + 0.45 + (1 - rest) * (0.55 + Math.sin(time * 1.9 + id) * 0.3 + Math.sin(time * 7 + id) * 0.07);
        // Сидя на цветке, бабочка медленно складывает крылья.
        const flap = Math.sin(time * lerp(21, 2.2, rest > 0.5 ? 1 : 0) + id) * 0.9 + 0.3;
        this.herds.butterfly.put(x, y, z, Math.atan2(-(nz - z), nx - x), 0.2, 0, 1.6, wings[Math.floor(id) % 4], [0, 0, 0, flap]);
      }
    }
    if (night) {
      const n = Math.min(this.herds.firefly.room, Math.round(insects * warm * 160));
      const size = 44;
      for (let i = 0; i < n; i++) {
        // Квадрат светлячков переезжает за взглядом целыми клетками, поэтому сами они не прыгают.
        const hx = ((i * 0.7548) % 1) * size;
        const hz = ((i * 0.5698) % 1) * size;
        const x = Math.round((focus.x - hx) / size) * size + hx + Math.sin(time * 0.31 + i) * 1.6;
        const z = Math.round((focus.z - hz) / size) * size + hz + Math.cos(time * 0.27 + i * 2) * 1.6;
        if (Math.max(Math.abs(x), Math.abs(z)) > t.half * 1.2) continue;
        const pulse = smoothstep(0.1, 0.9, Math.sin(time * 1.1 + i * 2.4)) * 3;
        if (pulse < 0.02) continue;
        const y = Math.max(t.heightAt(x, z), t.water ?? -1e9) + 0.7 + ((i * 0.37) % 1) * 1.8 + Math.sin(time * 0.8 + i * 3) * 0.35;
        this.herds.firefly.put(x, y, z, 0, 0, 0, 1.5, [0.42 * pulse, 0.85 * pulse, 0.06 * pulse], [0, 0, 0, 0]);
      }
    }
  }
}
