import * as THREE from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';

/**
 * gain: насколько небо темнее обычного дня после выравнивания экспозиции.
 * tint: оттенок солнца. Диск на снимках часто пересвечен до белого, цвет приходится возвращать.
 */
export interface SkyInfo { id: string; label: string; gain: number; tint: string }

export const SKIES: SkyInfo[] = [
  { id: 'day', label: 'Ясный день', gain: 1, tint: '#fff6e8' },
  { id: 'golden', label: 'Золотой час', gain: 0.8, tint: '#ffe0b0' },
  { id: 'sunset', label: 'Закат', gain: 0.5, tint: '#ffb078' },
  { id: 'overcast', label: 'Пасмурно', gain: 0.85, tint: '#ffffff' },
  { id: 'night', label: 'Лунная ночь', gain: 0.3, tint: '#b9c9ff' },
];

export interface SkyData {
  /** Небо целиком, вместе с диском солнца: для фона. */
  background: THREE.DataTexture;
  /** Небо без солнца: рассеянный свет. Солнце отдельно светит направленным источником с тенями. */
  ambient: THREE.DataTexture;
  sunDirection: THREE.Vector3;
  /** Где диск на самой карте. Свет для теней приходится поднимать, а блик должен сидеть на солнце. */
  diskDirection: THREE.Vector3;
  sunColor: THREE.Color;
  sunIntensity: number;
  /** Цвет неба у горизонта по кругу, HORIZON_N отсчётов RGBA: в него уходит дымка. */
  horizon: Float32Array;
  /** Множитель, приводящий разные небеса к сопоставимой яркости. */
  exposure: number;
}

export const HORIZON_N = 48;

/** Во сколько раз солнце может быть ярче неба. В реальности больше, но тогда тени проваливаются в чёрный. */
const MAX_SUN_RATIO = 3;

const luma = (r: number, g: number, b: number): number => r * 0.2126 + g * 0.7152 + b * 0.0722;

/** Направление для пикселя равнопромежуточной карты в соглашениях three.js. */
function direction(u: number, v: number, out: THREE.Vector3): THREE.Vector3 {
  const phi = (u - 0.5) * Math.PI * 2;
  const theta = (v - 0.5) * Math.PI;
  return out.set(Math.cos(theta) * Math.cos(phi), Math.sin(theta), Math.cos(theta) * Math.sin(phi));
}

/** Разбирает HDRI: находит солнце, измеряет его энергию и вынимает его из рассеянного света. */
export function analyzeSky(data: Float32Array, width: number, height: number, flipY: boolean): Omit<SkyData, 'background' | 'ambient'> & { ambientData: Float32Array } {
  const dir = new THREE.Vector3();
  const vOf = (y: number) => (flipY ? 1 - (y + 0.5) / height : (y + 0.5) / height);
  const domega = (y: number) => ((Math.PI * 2) / width) * (Math.PI / height) * Math.cos((vOf(y) - 0.5) * Math.PI);

  let peak = 0;
  let sum = 0;
  let weight = 0;
  for (let y = 0; y < height; y++) {
    if (vOf(y) < 0.5) continue;
    const w = domega(y);
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const l = luma(data[i], data[i + 1], data[i + 2]);
      if (l > peak) peak = l;
      sum += Math.min(l, 50) * w;
      weight += w;
    }
  }
  const mean = sum / Math.max(weight, 1e-6);
  const cap = Math.max(mean * 6, 1e-4);

  const ambientData = new Float32Array(data);
  const sun = new THREE.Vector3();
  const energy = [0, 0, 0];
  const threshold = Math.max(cap, peak * 0.25);
  const ring = new Float32Array(HORIZON_N * 4);
  let ambientIrr = 0;
  for (let y = 0; y < height; y++) {
    const v = vOf(y);
    const w = domega(y);
    const sinEl = Math.sin((v - 0.5) * Math.PI);
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const l = luma(data[i], data[i + 1], data[i + 2]);
      if (l > cap && sinEl > -0.02) {
        const k = cap / l;
        for (let c = 0; c < 3; c++) {
          energy[c] += data[i + c] * (1 - k) * w;
          ambientData[i + c] = data[i + c] * k;
        }
        if (l >= threshold) sun.addScaledVector(direction((x + 0.5) / width, v, dir), l * w);
      }
      if (sinEl > 0) ambientIrr += Math.min(l, cap) * sinEl * w;
      if (sinEl > 0.01 && sinEl < 0.12) {
        const h = Math.floor((x / width) * HORIZON_N) * 4;
        const k = Math.min(1, cap / Math.max(l, 1e-9)) * w;
        for (let c = 0; c < 3; c++) ring[h + c] += data[i + c] * k;
        ring[h + 3] += w;
      }
    }
  }
  const total = luma(energy[0], energy[1], energy[2]);
  const sunDirection = sun.lengthSq() > 0 ? sun.normalize() : new THREE.Vector3(0.4, 0.8, 0.3).normalize();
  const diskDirection = sunDirection.clone();
  // Слишком низкое солнце даёт бесконечные тени, немного приподнимаем.
  if (sunDirection.y < 0.13) {
    sunDirection.y = 0.13;
    sunDirection.normalize();
  }
  const horizon = new Float32Array(HORIZON_N * 4);
  for (let i = 0; i < HORIZON_N; i++) {
    for (let c = 0; c < 4; c++) {
      let v = 0;
      for (let d = -2; d <= 2; d++) v += ring[((i + d + HORIZON_N) % HORIZON_N) * 4 + c];
      horizon[i * 4 + c] = v;
    }
    for (let c = 0; c < 3; c++) horizon[i * 4 + c] /= Math.max(horizon[i * 4 + 3], 1e-6);
    horizon[i * 4 + 3] = 1;
  }
  const m = Math.max(...energy, 1e-6);
  const balance = Math.min(1, (MAX_SUN_RATIO * ambientIrr) / Math.max(total, 1e-6));
  return {
    ambientData, sunDirection, diskDirection, horizon,
    sunColor: new THREE.Color(energy[0] / m, energy[1] / m, energy[2] / m),
    sunIntensity: m * balance,
    exposure: 3.4 / Math.max(ambientIrr + 0.35 * total * balance, 1e-5),
  };
}

function equirect(data: Float32Array, width: number, height: number, flipY: boolean): THREE.DataTexture {
  const half = new Uint16Array(data.length);
  for (let i = 0; i < data.length; i++) half[i] = THREE.DataUtils.toHalfFloat(Math.min(data[i], 65000));
  const t = new THREE.DataTexture(half, width, height, THREE.RGBAFormat, THREE.HalfFloatType);
  t.mapping = THREE.EquirectangularReflectionMapping;
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.wrapS = THREE.RepeatWrapping;
  t.flipY = flipY;
  t.needsUpdate = true;
  return t;
}

export async function loadSky(url: string): Promise<SkyData> {
  const loader = new HDRLoader();
  loader.setDataType(THREE.FloatType);
  const tex = await loader.loadAsync(url);
  const { width, height } = tex.image as { width: number; height: number };
  const data = tex.image.data as unknown as Float32Array;
  tex.dispose();
  const { ambientData, ...info } = analyzeSky(data, width, height, true);
  return {
    ...info,
    background: equirect(data, width, height, true),
    ambient: equirect(ambientData, width, height, true),
  };
}
