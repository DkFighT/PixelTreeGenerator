import * as THREE from 'three';
import { clamp, smoothstep } from '../core/random';
import { tileNoise } from '../tree/textures';

const N = 256;
/** Порядок слоёв: трава, почва, камень, песок, снег. */
export const LAYERS = 5;

type Tile = ReturnType<typeof tileNoise>;

function pebbles(n: Tile, u: number, v: number, k: number): { edge: number; id: number } {
  const x = u * k;
  const y = v * k;
  let near = 9;
  let next = 9;
  let id = 0;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const cx = Math.floor(x) + i;
      const cy = Math.floor(y) + j;
      const a = n(cx, cy, k, k);
      const d = Math.hypot(cx + 0.15 + a * 0.7 - x, cy + 0.15 + n(cx + 3, cy + 5, k, k) * 0.7 - y);
      if (d < near) {
        next = near;
        near = d;
        id = a;
      } else if (d < next) next = d;
    }
  }
  return { edge: next - near, id };
}

/** Высота и яркость покрытия в точке бесшовной плитки. */
function surface(layer: number, n: Tile, u: number, v: number): { h: number; c: number } {
  const soft = n(u * 5, v * 5, 5, 5);
  const mid = n(u * 14, v * 14, 14, 14);
  const fine = n(u * 48, v * 48, 48, 48);
  if (layer === 0) {
    // Кочки и пучки травинок.
    const blades = n(u * 40 + mid * 1.5, v * 22, 40, 22);
    const h = soft * 0.35 + mid * 0.3 + blades * 0.35;
    return { h, c: 0.42 + 0.62 * h * h + (blades - 0.5) * 0.22 };
  }
  if (layer === 1) {
    const stone = pebbles(n, u, v, 13);
    const lump = smoothstep(0.06, 0.34, stone.edge) * smoothstep(0.35, 0.7, stone.id);
    const h = soft * 0.3 + mid * 0.22 + fine * 0.12 + lump * 0.4;
    return { h, c: 0.42 + h * 0.4 + lump * (0.1 + stone.id * 0.25) };
  }
  if (layer === 2) {
    // Глыбы с трещинами и сколами.
    const big = pebbles(n, u + soft * 0.05, v + mid * 0.03, 5);
    const small = pebbles(n, u + mid * 0.02, v, 14);
    const crack = smoothstep(0, 0.12, big.edge) * 0.65 + smoothstep(0, 0.16, small.edge) * 0.35;
    const h = crack * 0.62 + big.id * 0.18 + mid * 0.12 + fine * 0.08;
    return { h, c: 0.26 + crack * 0.42 + big.id * 0.14 + fine * 0.14 };
  }
  if (layer === 3) {
    // Рябь от ветра.
    const bend = soft * 0.16 + mid * 0.03;
    const ripple = Math.sin((v * 13 + bend * 13) * Math.PI * 2) * 0.5 + 0.5;
    const h = ripple ** 1.4 * 0.62 + soft * 0.28 + fine * 0.1;
    return { h, c: 0.62 + h * 0.34 };
  }
  const h = soft * 0.62 + mid * 0.3 + fine * 0.08;
  return { h, c: 0.82 + h * 0.16 };
}

const STEEP = [3.2, 4.2, 5.5, 3.4, 2.2];
let cached: THREE.DataArrayTexture | null = null;

/** Массив плиток: R яркость, G и B наклон нормали, A высота. Всё получается из одной функции высоты. */
export function groundTextures(): THREE.DataArrayTexture {
  if (cached) return cached;
  const data = new Uint8Array(N * N * 4 * LAYERS);
  const heights = new Float32Array(N * N);
  for (let layer = 0; layer < LAYERS; layer++) {
    const n = tileNoise(700 + layer * 31);
    const at = layer * N * N * 4;
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const { h, c } = surface(layer, n, x / N, y / N);
        heights[y * N + x] = h;
        const k = at + (y * N + x) * 4;
        data[k] = clamp(c, 0, 1) * 255;
        data[k + 3] = clamp(h, 0, 1) * 255;
      }
    }
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const dx = heights[y * N + ((x + 1) % N)] - heights[y * N + ((x + N - 1) % N)];
        const dy = heights[((y + 1) % N) * N + x] - heights[((y + N - 1) % N) * N + x];
        const nx = -dx * STEEP[layer];
        const ny = -dy * STEEP[layer];
        const l = Math.hypot(nx, ny, 1);
        const k = at + (y * N + x) * 4;
        data[k + 1] = (nx / l) * 127 + 128;
        data[k + 2] = (ny / l) * 127 + 128;
      }
    }
  }
  const t = new THREE.DataArrayTexture(data, N, N, LAYERS);
  t.format = THREE.RGBAFormat;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  cached = t;
  return t;
}
