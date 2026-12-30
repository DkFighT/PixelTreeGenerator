import * as THREE from 'three';
import { clamp, Rng, smoothstep } from '../core/random';
import type { BarkType, LeafType } from './params';

const CELL = 128;
type Ctx = CanvasRenderingContext2D;

function canvas(w: number, h: number): Ctx {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c.getContext('2d', { willReadFrequently: true })!;
}

/** Контур листа в единичных координатах: черешок в (0,0), кончик в (0,1). */
function leafPath(ctx: Ctx, type: LeafType | 'ivy' | 'petal'): void {
  ctx.beginPath();
  ctx.moveTo(0, 0);
  const mirror = (pts: [number, number][]) => {
    for (const [x, y] of pts) ctx.lineTo(x, y);
    for (const [x, y] of [...pts].reverse()) ctx.lineTo(-x, y);
  };
  switch (type) {
    case 'oak': {
      const pts: [number, number][] = [];
      for (let i = 0; i <= 40; i++) {
        const t = i / 40;
        const body = 0.3 * Math.sin(Math.PI * t ** 0.75) ** 0.8;
        pts.push([body * (1 + 0.32 * Math.sin(t * 24)), t]);
      }
      mirror(pts);
      break;
    }
    case 'maple':
      mirror([[0.05, 0.12], [0.34, 0.02], [0.3, 0.16], [0.52, 0.3], [0.42, 0.4], [0.55, 0.66], [0.34, 0.58], [0.26, 0.5], [0.24, 0.74], [0.12, 0.76], [0, 1]]);
      break;
    case 'ivy':
      mirror([[0.2, -0.06], [0.42, 0.14], [0.3, 0.34], [0.32, 0.56], [0.14, 0.62], [0, 1]]);
      break;
    case 'willow':
    case 'palm':
      ctx.quadraticCurveTo(0.14, 0.4, 0, 1);
      ctx.quadraticCurveTo(-0.14, 0.4, 0, 0);
      break;
    case 'round':
      ctx.bezierCurveTo(0.5, 0.05, 0.42, 0.62, 0, 1);
      ctx.bezierCurveTo(-0.42, 0.62, -0.5, 0.05, 0, 0);
      break;
    case 'petal':
      ctx.bezierCurveTo(0.42, 0.3, 0.45, 0.95, 0.06, 1);
      ctx.lineTo(0, 0.88);
      ctx.lineTo(-0.06, 1);
      ctx.bezierCurveTo(-0.45, 0.95, -0.42, 0.3, 0, 0);
      break;
    default:
      ctx.bezierCurveTo(0.36, 0.2, 0.34, 0.7, 0, 1);
      ctx.bezierCurveTo(-0.34, 0.7, -0.36, 0.2, 0, 0);
  }
  ctx.closePath();
}

type Draw = (ctx: Ctx, ink: (shade: number) => string) => void;

function leafAt(ctx: Ctx, ink: (s: number) => string, type: LeafType | 'ivy' | 'petal', x: number, y: number, angle: number, size: number, shade: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(size, size);
  leafPath(ctx, type);
  ctx.fillStyle = ink(shade);
  ctx.fill();
  if (type !== 'petal') {
    ctx.strokeStyle = ink(shade * 0.8);
    ctx.lineWidth = 0.035;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, 0.9);
    ctx.stroke();
  }
  ctx.restore();
}

/** Веточка из нескольких листьев на одной карточке: крона выходит плотной при малом числе полигонов. */
function sprig(type: LeafType): Draw {
  return (ctx, ink) => {
    const rng = new Rng(9001);
    if (type === 'palm') {
      ctx.save();
      ctx.scale(1, 1);
      ctx.beginPath();
      ctx.moveTo(-0.16, 0);
      ctx.quadraticCurveTo(-0.62, 0.45, 0, 1);
      ctx.quadraticCurveTo(0.62, 0.45, 0.16, 0);
      ctx.fillStyle = ink(0.95);
      ctx.fill();
      ctx.fillStyle = ink(0.7);
      ctx.fillRect(-0.05, 0, 0.1, 0.9);
      ctx.restore();
      return;
    }
    if (type === 'needle') {
      ctx.lineCap = 'round';
      ctx.strokeStyle = ink(0.55);
      ctx.lineWidth = 0.05;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, 0.86);
      ctx.stroke();
      for (let i = 0; i < 34; i++) {
        const t = i / 33;
        const y = 0.02 + t * 0.82;
        const s = i % 2 ? 1 : -1;
        const len = 0.36 * (1 - t * 0.45) * rng.range(0.8, 1.1);
        ctx.strokeStyle = ink(rng.range(0.75, 1.05));
        ctx.lineWidth = 0.042;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(s * len, y + len * 0.62);
        ctx.stroke();
      }
      return;
    }
    if (type === 'blossom') {
      for (let k = 0; k < 7; k++) {
        const x = [-0.27, 0.25, 0, -0.24, 0.27, 0.02, 0.0][k];
        const y = [0.24, 0.2, 0.44, 0.63, 0.66, 0.82, 0.14][k];
        const size = rng.range(0.17, 0.21);
        const turn = rng.next() * 6;
        for (let p = 0; p < 5; p++) leafAt(ctx, ink, 'petal', x, y, turn + (p * Math.PI * 2) / 5, size, rng.range(0.88, 1.05));
        ctx.fillStyle = ink(0.6);
        ctx.beginPath();
        ctx.arc(x, y, 0.035, 0, 7);
        ctx.fill();
      }
      return;
    }
    const long = type === 'willow';
    ctx.strokeStyle = ink(0.5);
    ctx.lineWidth = 0.025;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, 0.7);
    ctx.stroke();
    const pairs = long ? 6 : 3;
    for (let i = 0; i < pairs; i++) {
      const y = 0.06 + (i / pairs) * 0.62;
      for (const s of [-1, 1]) {
        const size = (long ? 0.42 : 0.46) * rng.range(0.88, 1.08);
        leafAt(ctx, ink, type, 0, y + rng.signed() * 0.03, s * (long ? -0.75 : -1.05) + rng.signed() * 0.16, size, rng.range(0.78, 1.05));
      }
    }
    leafAt(ctx, ink, type, 0, 0.55, rng.signed() * 0.1, 0.44, 1.05);
  };
}

const vineLeaf: Draw = (ctx, ink) => leafAt(ctx, ink, 'ivy', 0, 0.06, 0, 0.92, 1);
const flower: Draw = (ctx, ink) => {
  for (let p = 0; p < 5; p++) leafAt(ctx, ink, 'petal', 0, 0.5, (p * Math.PI * 2) / 5, 0.48, 0.95 + (p % 2) * 0.1);
  ctx.fillStyle = ink(0.45);
  ctx.beginPath();
  ctx.arc(0, 0.5, 0.1, 0, 7);
  ctx.fill();
};

const atlasCache = new Map<LeafType, THREE.DataTexture>();

/** Атлас 2x2: лист, лист лианы, цветок, сплошная заливка для плодов. Оттенки серые, цвет даёт вершина. */
export function leafAtlas(type: LeafType): THREE.DataTexture {
  const hit = atlasCache.get(type);
  if (hit) return hit;
  const size = CELL * 2;
  const color = canvas(size, size);
  const mask = canvas(size, size);
  color.fillStyle = 'rgb(215,215,215)';
  color.fillRect(0, 0, size, size);
  const cells: [Draw, number, number][] = [[sprig(type), 0, 0], [vineLeaf, 1, 0], [flower, 0, 1]];
  for (const [draw, cx, cy] of cells) {
    for (const [ctx, ink] of [
      [color, (s: number) => { const v = Math.round(clamp(s * 235, 0, 255)); return `rgb(${v},${v},${v})`; }],
      [mask, () => '#fff'],
    ] as [Ctx, (s: number) => string][]) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(cx * CELL + 2, cy * CELL + 2, CELL - 4, CELL - 4);
      ctx.clip();
      ctx.translate((cx + 0.5) * CELL, cy * CELL + 3);
      ctx.scale(CELL - 6, CELL - 6);
      draw(ctx, ink);
      ctx.restore();
    }
  }
  mask.fillStyle = '#fff';
  mask.fillRect(CELL, CELL, CELL, CELL);
  const rgb = color.getImageData(0, 0, size, size).data;
  const a = mask.getImageData(0, 0, size, size).data;
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = rgb[i];
    data[i + 1] = rgb[i + 1];
    data[i + 2] = rgb[i + 2];
    data[i + 3] = a[i + 3];
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  atlasCache.set(type, tex);
  return tex;
}

/** Бесшовный шум на торе: период px по горизонтали и py по вертикали. */
export function tileNoise(seed: number): (x: number, y: number, px: number, py: number) => number {
  const rng = new Rng(seed);
  const table = Float32Array.from({ length: 4096 }, () => rng.next());
  const at = (x: number, y: number, px: number, py: number) => table[((((x % px) + px) % px) * 57 + (((y % py) + py) % py) * 131) & 4095];
  return (x, y, px, py) => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const u = smoothstep(0, 1, x - ix);
    const v = smoothstep(0, 1, y - iy);
    const a = at(ix, iy, px, py);
    const b = at(ix + 1, iy, px, py);
    const c = at(ix, iy + 1, px, py);
    const d = at(ix + 1, iy + 1, px, py);
    return a + (b - a) * u + (c - a + (a - b - c + d) * u) * v;
  };
}

function barkHeight(type: BarkType, u: number, v: number, n: ReturnType<typeof tileNoise>): { h: number; c: number } {
  const fine = n(u * 32, v * 64, 32, 64);
  const warp = n(u * 4, v * 6, 4, 6) - 0.5;
  switch (type) {
    case 'ridged': {
      const w = n(u * 9 + warp * 2.2, v * 5, 9, 5);
      const ridge = Math.abs(w - 0.5) * 2;
      const h = smoothstep(0.02, 0.5, ridge) * 0.8 + fine * 0.2;
      return { h, c: 0.36 + 0.62 * h };
    }
    case 'plates': {
      // Диаграмма Вороного: чешуйки с тёмными трещинами.
      let d1 = 9;
      let d2 = 9;
      const gx = 6;
      const gy = 9;
      const x = u * gx + warp * 0.6;
      const y = v * gy;
      for (let j = -1; j <= 1; j++) {
        for (let i = -1; i <= 1; i++) {
          const cx = Math.floor(x) + i;
          const cy = Math.floor(y) + j;
          const px = cx + n(cx, cy, gx, gy);
          const py = cy + n(cx + 0, cy, gx, gy) * 0.8;
          const d = Math.hypot((x - px) * 0.9, (y - py) * 0.75);
          if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
        }
      }
      const h = smoothstep(0, 0.22, d2 - d1) * 0.8 + fine * 0.2;
      return { h, c: 0.42 + 0.56 * h };
    }
    case 'birch': {
      const streak = n(u * 5, v * 34, 5, 34);
      const gate = n(u * 3 + 0.4, v * 9, 3, 9);
      const mark = smoothstep(0.66, 0.78, streak * 0.75 + gate * 0.4);
      const scar = smoothstep(0.8, 0.9, n(u * 3, v * 4, 3, 4)) * smoothstep(0.35, 0.6, fine);
      const dark = Math.max(mark, scar);
      return { h: 0.7 - dark * 0.5 + fine * 0.1, c: 0.97 - dark * 0.8 - fine * 0.08 };
    }
    case 'rings': {
      const line = Math.sin((v * 11 + warp * 0.35) * Math.PI * 2) * 0.5 + 0.5;
      const h = smoothstep(0.08, 0.5, line) * 0.75 + fine * 0.25;
      return { h, c: 0.45 + 0.52 * h };
    }
    case 'smooth': {
      const soft = n(u * 5, v * 7, 5, 7);
      return { h: soft * 0.6 + fine * 0.25, c: 0.74 + soft * 0.2 - fine * 0.1 };
    }
  }
}

export interface BarkMaps { map: THREE.DataTexture; normalMap: THREE.DataTexture }
const barkCache = new Map<BarkType, BarkMaps>();

export function barkMaps(type: BarkType): BarkMaps {
  const hit = barkCache.get(type);
  if (hit) return hit;
  const W = 128;
  const H = 256;
  const n = tileNoise(4242);
  const heights = new Float32Array(W * H);
  const col = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const { h, c } = barkHeight(type, x / W, y / H, n);
      const i = y * W + x;
      heights[i] = h;
      const v = Math.round(clamp(c, 0, 1) * 255);
      col.set([v, v, v, 255], i * 4);
    }
  }
  const nor = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dx = heights[y * W + ((x + 1) % W)] - heights[y * W + ((x - 1 + W) % W)];
      const dy = heights[((y + 1) % H) * W + x] - heights[((y - 1 + H) % H) * W + x];
      const nx = -dx * 2.2;
      const ny = -dy * 2.2;
      const l = Math.hypot(nx, ny, 1);
      nor.set([((nx / l) * 0.5 + 0.5) * 255, ((ny / l) * 0.5 + 0.5) * 255, ((1 / l) * 0.5 + 0.5) * 255, 255], (y * W + x) * 4);
    }
  }
  const make = (data: Uint8Array, srgb: boolean) => {
    const t = new THREE.DataTexture(data, W, H, THREE.RGBAFormat);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = true;
    t.needsUpdate = true;
    return t;
  };
  const maps = { map: make(col, true), normalMap: make(nor, false) };
  barkCache.set(type, maps);
  return maps;
}
