import { decodePng, encodePng, type GrayImage } from '../core/png';
import { clamp, lerp } from '../core/random';
import { MAP_N } from './relief';
import type { Terrain } from './terrain';

export type MapKind = 'height' | 'normal' | 'albedo' | 'splat' | 'ao';

export interface HeightField { n: number; min: number; max: number; data: Float32Array }

/** Высоты участка сеткой n на n вместе с правками кистью. */
export function heightField(terrain: Terrain, n: number, sculpt: Float32Array | null): HeightField {
  const data = terrain.heights(n, sculpt);
  let min = Infinity;
  let max = -Infinity;
  for (const h of data) {
    min = Math.min(min, h);
    max = Math.max(max, h);
  }
  return { n, min, max, data };
}

export function heightTo16(f: HeightField): Uint16Array {
  const range = Math.max(1e-6, f.max - f.min);
  return Uint16Array.from(f.data, (h) => Math.round(((h - f.min) / range) * 65535));
}

const srgb = (v: number): number => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055) * 255;

/** Восьмибитная карта: 3 канала, у карты покрытий 4. */
export function paintMap(kind: Exclude<MapKind, 'height'>, terrain: Terrain, f: HeightField): Uint8Array {
  const { n, data } = f;
  const size = terrain.half * 2;
  const cell = size / (n - 1);
  const channels = kind === 'splat' ? 4 : 3;
  const out = new Uint8Array(n * n * channels);
  const h = (i: number, j: number) => data[clamp(j, 0, n - 1) * n + clamp(i, 0, n - 1)];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = (j * n + i) * channels;
      const x = i * cell - terrain.half;
      const z = j * cell - terrain.half;
      if (kind === 'albedo') terrain.colorAt(x, z).forEach((v, c) => (out[k + c] = clamp(srgb(v), 0, 255)));
      else if (kind === 'splat') for (const c of [0, 1, 2, 3] as const) out[k + c] = clamp(terrain.cover(c, x, z), 0, 1) * 255;
      else if (kind === 'normal') {
        const sx = (h(i + 1, j) - h(i - 1, j)) / (cell * (i > 0 && i < n - 1 ? 2 : 1));
        const sz = (h(i, j + 1) - h(i, j - 1)) / (cell * (j > 0 && j < n - 1 ? 2 : 1));
        const len = Math.hypot(sx, sz, 1);
        // Зелёный канал смотрит вверх картинки, как принято в OpenGL, Unity, Godot и Blender.
        out[k] = 127.5 - (sx / len) * 127.5;
        out[k + 1] = 127.5 + (sz / len) * 127.5;
        out[k + 2] = 127.5 + 127.5 / len;
      } else {
        // Доля открытого неба: по восьми сторонам ищем самый высокий горизонт.
        let open = 0;
        for (let d = 0; d < 8; d++) {
          const [dx, dz] = [Math.cos((d * Math.PI) / 4), Math.sin((d * Math.PI) / 4)];
          let rise = 0;
          for (let m = 1; m <= 16; m *= 1.6) rise = Math.max(rise, (h(Math.round(i + (dx * m) / cell), Math.round(j + (dz * m) / cell)) - h(i, j)) / m);
          open += 1 - rise / Math.hypot(1, rise);
        }
        out.fill(clamp(open / 8, 0, 1) * 255, k, k + 3);
      }
    }
  }
  return out;
}

export async function mapFile(kind: MapKind, terrain: Terrain, f: HeightField): Promise<Blob> {
  if (kind === 'height') return encodePng(f.n, f.n, 1, heightTo16(f));
  return encodePng(f.n, f.n, kind === 'splat' ? 4 : 3, paintMap(kind, terrain, f));
}

/** Приводит картинку к сетке MAP_N и растягивает высоты на весь диапазон. */
export function toHeightmap(image: GrayImage): Uint16Array {
  const { width: w, height: h, bits } = image;
  let { data } = image;
  if (bits === 8) {
    // 256 ступеней видны на пологих склонах как террасы, лёгкое размытие их убирает.
    const soft = new Float32Array(data.length);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let sum = 0;
        for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) sum += data[clamp(y + j, 0, h - 1) * w + clamp(x + i, 0, w - 1)];
        soft[y * w + x] = sum / 9;
      }
    }
    data = soft;
  }
  const out = new Float32Array(MAP_N * MAP_N);
  let min = Infinity;
  let max = -Infinity;
  // Крупную карту усредняем по площади ячейки, мелкую растягиваем плавно.
  const taps = Math.max(1, Math.min(8, Math.round(Math.max(w, h) / MAP_N)));
  for (let j = 0; j < MAP_N; j++) {
    for (let i = 0; i < MAP_N; i++) {
      let sum = 0;
      for (let t = 0; t < taps * taps; t++) {
        const u = clamp(((i + (((t % taps) + 0.5) / taps - 0.5)) / (MAP_N - 1)) * (w - 1), 0, w - 1);
        const v = clamp(((j + ((Math.floor(t / taps) + 0.5) / taps - 0.5)) / (MAP_N - 1)) * (h - 1), 0, h - 1);
        const x = Math.min(Math.max(0, w - 2), Math.floor(u));
        const y = Math.min(Math.max(0, h - 2), Math.floor(v));
        const x1 = Math.min(w - 1, x + 1);
        const y1 = Math.min(h - 1, y + 1);
        sum += lerp(lerp(data[y * w + x], data[y * w + x1], u - x), lerp(data[y1 * w + x], data[y1 * w + x1], u - x), v - y);
      }
      const value = sum / (taps * taps);
      out[j * MAP_N + i] = value;
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
  }
  const range = max - min;
  if (!(range > 1e-5)) throw new Error('Карта одного цвета: высот в ней нет');
  return Uint16Array.from(out, (v) => Math.round(((v - min) / range) * 65535));
}

/** Квадратный RAW без заголовка, 16 бит, младший байт первый: формат ландшафтов Unity и Unreal. */
export function decodeRaw16(bytes: Uint8Array): GrayImage {
  const n = Math.round(Math.sqrt(bytes.length / 2));
  if (n < 2 || n * n * 2 !== bytes.length) throw new Error('RAW должен быть квадратным, 16 бит на точку');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: n, height: n, bits: 16, data: Float32Array.from({ length: n * n }, (_, i) => view.getUint16(i * 2, true) / 65535) };
}

export async function readHeightmap(file: File): Promise<Uint16Array> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (/\.(raw|r16)$/i.test(file.name)) return toHeightmap(decodeRaw16(bytes));
  const exact = await decodePng(bytes);
  if (exact) return toHeightmap(exact);
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const gray = Float32Array.from({ length: data.length / 4 }, (_, i) => (data[i * 4] * 0.2126 + data[i * 4 + 1] * 0.7152 + data[i * 4 + 2] * 0.0722) / 255);
  return toHeightmap({ width: canvas.width, height: canvas.height, data: gray, bits: 8 });
}
