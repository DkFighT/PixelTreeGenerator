/** Детерминированный ГПСЧ (mulberry32): одинаковое зерно всегда даёт одинаковое дерево. */
export class Rng {
  private state: number;

  constructor(readonly seed: number) {
    this.state = seed >>> 0;
  }

  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  range(a: number, b: number): number {
    return a + (b - a) * this.next();
  }

  /** Случайное число в [-1, 1). */
  signed(): number {
    return this.next() * 2 - 1;
  }

  int(n: number): number {
    return Math.floor(this.next() * n);
  }

  /**
   * Независимый поток. Части дерева берут числа из разных потоков, поэтому
   * изменение корней не перетасовывает ветки и листья.
   */
  fork(label: number): Rng {
    let h = Math.imul(this.seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(label + 1, 0xc2b2ae35);
    h ^= h >>> 15;
    h = Math.imul(h, 0x27d4eb2f);
    return new Rng((h ^ (h >>> 13)) >>> 0);
  }
}

const GRAD_X = Float64Array.from({ length: 256 }, (_, i) => Math.cos((i / 128) * Math.PI));
const GRAD_Y = Float64Array.from({ length: 256 }, (_, i) => Math.sin((i / 128) * Math.PI));

/** Двумерный градиентный шум с собственным зерном, значения примерно в [-1, 1]. */
export class Noise2 {
  private readonly perm = new Uint8Array(512);

  constructor(seed: number) {
    const rng = new Rng(seed);
    const p = Array.from({ length: 256 }, (_, i) => i);
    for (let i = 255; i > 0; i--) {
      const j = rng.int(i + 1);
      [p[i], p[j]] = [p[j], p[i]];
    }
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255];
  }

  private grad(ix: number, iy: number, dx: number, dy: number): number {
    const a = this.perm[this.perm[ix & 255] + (iy & 255)];
    return GRAD_X[a] * dx + GRAD_Y[a] * dy;
  }

  at(x: number, y: number): number {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = x - ix;
    const fy = y - iy;
    const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
    const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const a = this.grad(ix, iy, fx, fy);
    const b = this.grad(ix + 1, iy, fx - 1, fy);
    const c = this.grad(ix, iy + 1, fx, fy - 1);
    const d = this.grad(ix + 1, iy + 1, fx - 1, fy - 1);
    return (a + (b - a) * u + (c - a + (a - b - c + d) * u) * v) * 1.5;
  }

  fbm(x: number, y: number, octaves: number, gain = 0.5): number {
    let sum = 0;
    let amp = 1;
    let norm = 0;
    for (let i = 0; i < octaves; i++) {
      sum += this.at(x, y) * amp;
      norm += amp;
      amp *= gain;
      x = x * 2.03 + 17.1;
      y = y * 2.03 - 9.7;
    }
    return sum / norm;
  }

  /** Хребты: острые гребни, значения в [0, 1]. */
  ridged(x: number, y: number, octaves: number): number {
    let sum = 0;
    let amp = 1;
    let norm = 0;
    for (let i = 0; i < octaves; i++) {
      const n = 1 - Math.min(1, Math.abs(this.at(x, y)));
      sum += n * n * amp;
      norm += amp;
      amp *= 0.5;
      x = x * 2.1 + 5.3;
      y = y * 2.1 + 11.9;
    }
    return sum / norm;
  }
}

export const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const smoothstep = (a: number, b: number, v: number): number => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
