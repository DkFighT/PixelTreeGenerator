import * as THREE from 'three';
import { clamp, lerp, smoothstep } from '../core/random';

const N = 144;
/** Расстояние до берега, дальше которого вода считается открытой, метры. */
const OPEN = 15;
/** Высота гребня в открытой воде при ползунке 1 и обычном ветре, метры. */
const HEIGHT = 0.34;

export interface Seabed { half: number; water: number | null; heightAt(x: number, z: number): number }

const fract = (v: number): number => v - Math.floor(v);
const hash = (v: number): number => fract(Math.sin(v * 12.9898) * 43758.5453);

/**
 * Прибой. Карта берега хранит глубину и расстояние до суши: по расстоянию гребни заворачивают вдоль берега,
 * по глубине понятно, где волне рушиться. Высота волны считается и в шейдере, и здесь: на ней качаются утки.
 */
export class Surf {
  readonly map = new THREE.DataTexture(new Uint16Array(N * N * 2), N, N, THREE.RGFormat, THREE.HalfFloatType);
  readonly uniforms = {
    tShore: { value: this.map },
    /** x: метры в координаты карты; y: сила волн. */
    uSurf: { value: new THREE.Vector2(0.001, 0) },
  };
  private readonly shore = new Float32Array(N * N);
  private span = 1;
  /** Доля открытой воды от 0 до 1: на прудах прибоя нет, у моря он полный. */
  open = 0;

  constructor() {
    this.map.minFilter = this.map.magFilter = THREE.LinearFilter;
  }

  /** Снимает карту берега. Вызывается, когда изменилась земля или уровень воды. */
  chart(land: Seabed): void {
    this.open = 0;
    if (land.water === null) return;
    this.span = land.half * 4.2;
    const cell = this.span / N;
    const far = this.shore;
    const depth = new Float32Array(N * N);
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const k = j * N + i;
        depth[k] = land.water - land.heightAt((i + 0.5) * cell - this.span / 2, (j + 0.5) * cell - this.span / 2);
        far[k] = depth[k] > 0 ? 1e4 : 0;
      }
    }
    // Расстояние до суши расходится волной за два прохода: туда и обратно.
    const relax = (k: number, i: number, j: number, di: number, dj: number, step: number) => {
      const a = i + di;
      const b = j + dj;
      if (a >= 0 && b >= 0 && a < N && b < N) far[k] = Math.min(far[k], far[b * N + a] + step);
    };
    for (const s of [-1, 1]) {
      for (let q = 0; q < N * N; q++) {
        const k = s < 0 ? q : N * N - 1 - q;
        const i = k % N;
        const j = (k - i) / N;
        relax(k, i, j, s, 0, cell);
        relax(k, i, j, 0, s, cell);
        relax(k, i, j, s, s, cell * 1.4142);
        relax(k, i, j, -s, s, cell * 1.4142);
      }
    }
    let wide = 0;
    for (const d of far) if (d > OPEN) wide++;
    this.open = smoothstep(0.08, 0.4, wide / (N * N));
    if (this.open === 0) return;
    // Размытие убирает изломы: иначе на гребнях видна сетка карты.
    const soft = new Float32Array(N * N);
    for (let pass = 0; pass < 2; pass++) {
      for (let j = 0; j < N; j++) {
        for (let i = 0; i < N; i++) {
          let sum = 0;
          for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) sum += Math.min(200, far[clamp(j + b, 0, N - 1) * N + clamp(i + a, 0, N - 1)]);
          soft[j * N + i] = sum / 9;
        }
      }
      far.set(soft);
    }
    const data = this.map.image.data as Uint16Array;
    for (let k = 0; k < N * N; k++) {
      data[k * 2] = THREE.DataUtils.toHalfFloat(clamp(depth[k], -50, 50));
      data[k * 2 + 1] = THREE.DataUtils.toHalfFloat(far[k]);
    }
    this.map.needsUpdate = true;
    this.uniforms.uSurf.value.x = 1 / this.span;
  }

  set(strength: number, wind: number): void {
    this.uniforms.uSurf.value.y = strength * this.open * (0.55 + 0.45 * Math.min(2, wind));
  }

  /** Насколько вода приподнята в точке. Повторяет surf() из шейдера. */
  heightAt(x: number, z: number, time: number, windX: number, windZ: number): number {
    const power = this.uniforms.uSurf.value.y;
    if (power <= 0) return 0;
    const u = x / this.span + 0.5;
    const v = z / this.span + 0.5;
    const fi = clamp(u * N - 0.5, 0, N - 1.001);
    const fj = clamp(v * N - 0.5, 0, N - 1.001);
    const i = Math.floor(fi);
    const j = Math.floor(fj);
    const at = (a: number, b: number) => this.shore[(j + b) * N + i + a];
    const near = lerp(lerp(at(0, 0), at(1, 0), fi - i), lerp(at(0, 1), at(1, 1), fi - i), fj - j);
    const d = lerp(near, 60, smoothstep(0.42, 0.5, Math.max(Math.abs(u - 0.5), Math.abs(v - 0.5))));

    const crest = (s: number) => (0.5 + 0.5 * Math.sin(s)) ** 1.6 * 2 - 0.85;
    const side = z * windX - x * windZ;
    const line = x * windX + z * windZ;
    const run = line + 5 * Math.sin(side * 0.041 + 1.7 * Math.sin(line * 0.017 + side * 0.009)) + 2.4 * Math.sin(side * 0.103 - line * 0.031);
    const group = 0.62 + 0.38 * Math.sin(side * 0.053 + line * 0.029 + 1.9 * Math.sin(line * 0.037 - side * 0.019) - time * 0.11);
    const rolling = group * ( 0.5 * crest(run * 0.27 + side * 0.05 - time * 0.95) + 0.3 * crest(run * 0.41 - side * 0.12 - time * 1.25) + 0.2 * crest(run * 0.53 + side * 0.2 - time * 1.45));
    const bend = 1.5 * Math.sin(x * 0.043 + 1.3 * Math.sin(z * 0.031)) + 1.1 * Math.sin(z * 0.057 - x * 0.021);
    const phase = (d * 0.52 + time * 0.85 + bend) / 6.2831853;
    const f = fract(phase);
    const size = 0.55 + 0.45 * hash(Math.floor(phase));
    const wall = smoothstep(0, 0.24, f) * (1 - smoothstep(0.2, 1, f));
    const shoal = smoothstep(34, 13, d) * lerp(0.3, 1, smoothstep(0, 7, d));
    return HEIGHT * power * (rolling * smoothstep(5, 36, d) * 0.8 + (wall * size - 0.3) * shoal * 1.5);
  }
}

/** Высота волны, пена и расстояние до берега в точке. Нужны uTime и uWind. */
export const SURF_PARS = /* glsl */ `
uniform sampler2D tShore;
uniform vec2 uSurf;
float surfCrest(float s) { return pow(0.5 + 0.5 * sin(s), 1.6) * 2.0 - 0.85; }
vec3 surf(vec2 p) {
  vec2 uv = p * uSurf.x + 0.5;
  vec2 shore = textureLod(tShore, uv, 0.0).rg;
  float d = mix(shore.g, 60.0, smoothstep(0.42, 0.5, max(abs(uv.x - 0.5), abs(uv.y - 0.5))));

  // Открытая вода: три пологих вала по ветру.
  float side = p.y * uWind.x - p.x * uWind.y;
  float line = dot(p, uWind.xy);
  float run = line + 5.0 * sin(side * 0.041 + 1.7 * sin(line * 0.017 + side * 0.009)) + 2.4 * sin(side * 0.103 - line * 0.031);
  float group = 0.62 + 0.38 * sin(side * 0.053 + line * 0.029 + 1.9 * sin(line * 0.037 - side * 0.019) - uTime * 0.11);
  float rolling = group * ( 0.5 * surfCrest(run * 0.27 + side * 0.05 - uTime * 0.95) + 0.3 * surfCrest(run * 0.41 - side * 0.12 - uTime * 1.25) + 0.2 * surfCrest(run * 0.53 + side * 0.2 - uTime * 1.45));
  float open = smoothstep(5.0, 36.0, d);

  // У берега гребни идут вдоль него: крутая сторона обращена к суше, за гребнем тянется пена.
  float bend = 1.5 * sin(p.x * 0.043 + 1.3 * sin(p.y * 0.031)) + 1.1 * sin(p.y * 0.057 - p.x * 0.021);
  float phase = (d * 0.52 + uTime * 0.85 + bend) / 6.2831853;
  float f = fract(phase);
  float size = 0.55 + 0.45 * fract(sin(floor(phase) * 12.9898) * 43758.5453);
  float wall = smoothstep(0.0, 0.24, f) * (1.0 - smoothstep(0.2, 1.0, f));
  float shoal = smoothstep(34.0, 13.0, d) * mix(0.3, 1.0, smoothstep(0.0, 7.0, d));
  float height = ${HEIGHT} * (rolling * open * 0.8 + (wall * size - 0.3) * shoal * 1.5);

  // Рушится волна ближе к берегу, а в открытом море белеют лишь отдельные гребни.
  float broken = smoothstep(19.0, 10.0, d) * smoothstep(0.04, 0.2, f) * pow(1.0 - smoothstep(0.18, 0.85, f), 1.5) * size;
  float patches = sin(p.x * 0.31 + p.y * 0.17 + uTime * 0.2) * sin(p.y * 0.37 - p.x * 0.11);
  float caps = open * smoothstep(0.62, 0.95, rolling) * smoothstep(0.1, 0.6, patches) * 0.55;
  return vec3(height * uSurf.y, clamp((broken + caps) * min(1.0, uSurf.y * 1.6), 0.0, 1.0), d);
}
`;
