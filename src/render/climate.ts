import * as THREE from 'three';
import { clamp, lerp, smoothstep } from '../core/random';

export type WeatherType = 'clear' | 'cloudy' | 'fog' | 'rain' | 'storm' | 'snow' | 'blizzard';

export interface SeasonSettings {
  /** 0 это начало января, 6.5 середина июля, 12 конец декабря. */
  month: number;
  leafFall: number;
}

export interface WeatherSettings { type: WeatherType; power: number }

/** Состояние природы, в которое сводятся сезон и погода. Все поля плавно меняются, поэтому это просто числа. */
export interface Climate {
  autumn: number;
  /** Доля листвы, оставшейся на листопадных деревьях. */
  keep: number;
  spring: number;
  snow: number;
  wet: number;
  cloud: number;
  rain: number;
  snowfall: number;
  haze: number;
  gale: number;
  thunder: number;
  leafRate: number;
}

export const WEATHER: [WeatherType, string][] = [
  ['clear', 'Ясно'], ['cloudy', 'Облачно'], ['fog', 'Туман'], ['rain', 'Дождь'], ['storm', 'Гроза'], ['snow', 'Снег'], ['blizzard', 'Метель'],
];

type Effect = Partial<Pick<Climate, 'wet' | 'cloud' | 'rain' | 'snowfall' | 'haze' | 'thunder' | 'snow'>> & { gale?: number };
const EFFECTS: Record<WeatherType, Effect> = {
  clear: {},
  cloudy: { cloud: 1, haze: 0.15 },
  fog: { cloud: 1, haze: 2.6, wet: 0.35 },
  rain: { cloud: 1, rain: 0.6, wet: 1, haze: 0.7, gale: 0.3 },
  storm: { cloud: 1, rain: 1, wet: 1, haze: 0.9, gale: 1.3, thunder: 1 },
  snow: { cloud: 1, snowfall: 0.55, snow: 0.85, haze: 0.8, gale: 0.1 },
  blizzard: { cloud: 1, snowfall: 1, snow: 1, haze: 1.6, gale: 1.6 },
};

const ramp = smoothstep;

export function computeClimate(season: SeasonSettings, weather: WeatherSettings): Climate {
  const m = clamp(season.month, 0, 12);
  const keep = m < 7 ? ramp(3.1, 4.1, m) : 1 - ramp(9.2, 10.8, m);
  const autumn = m < 7 ? 1 - ramp(2.3, 3.1, m) : ramp(8.1, 9.3, m);
  const spring = ramp(3.1, 4.1, m) * (1 - ramp(4.8, 5.8, m));
  const winter = m < 7 ? 1 - ramp(1.9, 2.9, m) : ramp(10.9, 11.7, m);
  const e = EFFECTS[weather.type] ?? EFFECTS.clear;
  const p = clamp(weather.power, 0, 1.5);
  const shed = ramp(8.7, 9.4, m) * (1 - ramp(10.4, 10.9, m));
  return {
    autumn, keep, spring,
    snow: Math.min(1, Math.max(winter, (e.snow ?? 0) * Math.min(1, p))),
    wet: Math.min(1, (e.wet ?? 0) * p),
    cloud: e.cloud ?? 0,
    rain: Math.min(1.2, (e.rain ?? 0) * p),
    snowfall: Math.min(1.2, (e.snowfall ?? 0) * p),
    haze: (e.haze ?? 0) * p,
    gale: 1 + (e.gale ?? 0) * p,
    thunder: (e.thunder ?? 0) * p,
    leafRate: season.leafFall * Math.max(0.04 * keep, shed),
  };
}

export function blendClimate(a: Climate, b: Climate, t: number): Climate {
  const out = { ...a };
  for (const k of Object.keys(out) as (keyof Climate)[]) out[k] = Math.abs(b[k] - a[k]) < 0.002 ? b[k] : lerp(a[k], b[k], t);
  return out;
}

export const climateUniforms = {
  /** x осень, y доля листвы, z весна, w снег. */
  uSeason: { value: new THREE.Vector4(0, 1, 0, 0) },
  uWet: { value: 0 },
  /** Тени облаков: сдвиг по x и z, сила. */
  uClouds: { value: new THREE.Vector3(0, 0, 0) },
};

export function applyClimateUniforms(c: Climate): void {
  climateUniforms.uSeason.value.set(c.autumn, c.keep, c.spring, c.snow);
  climateUniforms.uWet.value = c.wet;
}

/** Выполняет действие так, будто на дворе сухое лето: миниатюры библиотеки не зависят от сезона. */
export function inSummer<T>(action: () => T): T {
  const season = climateUniforms.uSeason.value.clone();
  const wet = climateUniforms.uWet.value;
  const clouds = climateUniforms.uClouds.value.z;
  climateUniforms.uClouds.value.z = 0;
  climateUniforms.uSeason.value.set(0, 1, 0, 0);
  climateUniforms.uWet.value = 0;
  try {
    return action();
  } finally {
    climateUniforms.uSeason.value.copy(season);
    climateUniforms.uWet.value = wet;
    climateUniforms.uClouds.value.z = clouds;
  }
}

/**
 * Снег и влага поверх любого MeshStandardMaterial.
 * plants: перекрашивать зелень по сезону; litter: рассыпать по земле опавшие листья;
 * bare: снег не ложится вовсе (звери, птицы);
 * crown: снег лежит только на верхушках пучков, чтобы хвоя оставалась видна.
 */
export function injectSurface(shader: THREE.WebGLProgramParametersWithUniforms, options: { plants?: boolean; litter?: boolean; crown?: boolean; bare?: boolean } = {}): void {
  Object.assign(shader.uniforms, climateUniforms);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', /* glsl */ `#include <common>
      uniform vec4 uSeason;
      uniform float uWet;
      uniform vec3 uClouds;
      float cHash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
      float cNoise(vec2 p) {
        vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(cHash(i), cHash(i + vec2(1, 0)), f.x), mix(cHash(i + vec2(0, 1)), cHash(i + vec2(1, 1)), f.x), f.y);
      }`)
    .replace('#include <normal_fragment_maps>', /* glsl */ `#include <normal_fragment_maps>
      {
        vec3 spot = cameraPosition - transpose(mat3(viewMatrix)) * vViewPosition;
        float up = dot(normal, viewMatrix[1].xyz);
        ${options.plants ? /* glsl */ `
        float green = smoothstep(0.0, 0.14, (diffuseColor.g - diffuseColor.r) / max(diffuseColor.g, 1e-4));
        diffuseColor.rgb *= mix(vec3(1.0), vec3(1.5, 1.02, 0.6), uSeason.x * 0.85 * green);
        diffuseColor.rgb *= mix(vec3(1.0), vec3(0.88, 1.16, 0.8), uSeason.z * green);` : ''}
        ${options.litter ? /* glsl */ `
        {
          float shed = uSeason.x * (1.0 - uSeason.y * 0.75);
          float patchy = smoothstep(0.3, 0.75, cNoise(spot.xz * 0.23));
          float close = exp(-length(vViewPosition) * 0.022);
          vec2 cell = floor(spot.xz * 5.0);
          float leaf = step(1.0 - 0.5 * shed * (0.35 + patchy), cHash(cell));
          float amount = mix(0.3 * shed * patchy, leaf, close) * smoothstep(0.6, 0.85, up);
          vec3 tone = mix(vec3(0.55, 0.19, 0.045), vec3(0.72, 0.42, 0.08), cHash(cell + 7.7));
          diffuseColor.rgb = mix(diffuseColor.rgb, tone, amount * 0.85);
        }` : ''}
        if (uClouds.z > 0.0) {
          vec2 sky = spot.xz * 0.0052 + uClouds.xy;
          float shade = smoothstep(0.5, 0.68, cNoise(sky) * 0.68 + cNoise(sky * 2.7 + 5.0) * 0.32);
          diffuseColor.rgb *= 1.0 - 0.42 * uClouds.z * shade;
        }
        float edge = mix(1.1, ${options.crown ? '0.62' : '0.3'}, uSeason.w);
        float cover = ${options.bare ? '0.0' : 'smoothstep(edge, edge + 0.35, up * 0.8 + cNoise(spot.xz * 1.9 + spot.y) * 0.3)'};
        float damp = uWet * (1.0 - cover);
        diffuseColor.rgb *= 1.0 - 0.42 * damp;
        roughnessFactor = mix(roughnessFactor, 0.3, damp * 0.75 * smoothstep(-0.2, 0.8, up));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.8, 0.86, 0.95), cover * 0.94);
        roughnessFactor = mix(roughnessFactor, 0.85, cover);
      }`);
}

/** Дробная часть числа, как fract в GLSL. */
const fract = (v: number): number => v - Math.floor(v);

export interface LeafSeasonParams { fall: number; bloom: number }
export interface LeafFate { gone: boolean; turn: number; bloom: boolean; mix: number }

/** Судьба листа по его случайному числу. Повторяет расчёт из LEAF_SEASON_GLSL для экспорта модели. */
export function leafFate(phase: number, season: THREE.Vector4, p: LeafSeasonParams): LeafFate {
  const rnd = fract(Math.abs(phase) / 6.2831853);
  const other = fract(rnd * 57.31);
  return {
    gone: rnd > lerp(1, season.y, p.fall),
    turn: smoothstep(other * 0.6, other * 0.6 + 0.4, season.x) * p.fall,
    bloom: fract(rnd * 173.7) < p.bloom * season.z * p.fall,
    mix: other,
  };
}

export const LEAF_SEASON_PARS = /* glsl */ `
uniform vec4 uSeason;
uniform float uFall;
uniform float uBloom;
uniform float uLeafLum;
uniform vec3 uAutumnA;
uniform vec3 uAutumnB;
uniform vec3 uBloomColor;
uniform vec3 uTwig;
`;

/** Вставляется после расчёта ветра: transformed, vMapUv и vColor уже готовы. */
export const LEAF_SEASON_GLSL = /* glsl */ `
{
  float rnd = fract(abs(aFlutter.y) / 6.2831853);
  float other = fract(rnd * 57.31);
  bool leaf = uv.x < 0.5 && uv.y < 0.5;
  bool fruit = uv.x > 0.5 && uv.y > 0.5;
  bool flower = uv.x < 0.5 && uv.y > 0.5;
  bool gone = leaf && rnd > mix(1.0, uSeason.y, uFall);
  // У дальних деревьев нет мелких веток, поэтому половина карточек остаётся и изображает голую крону.
  bool twig = gone && aFlutter.y < 0.0 && other < 0.5;
  if (gone && !twig) transformed = vec3(0.0);
  if (fruit && uSeason.y * (1.0 - uSeason.z) < 0.35 && uFall > 0.5) transformed = vec3(0.0);
  if (flower && uSeason.y * (1.0 - uSeason.x) < 0.4) transformed = vec3(0.0);
  bool bloom = leaf && !gone && fract(rnd * 173.7) < uBloom * uSeason.z * uFall;
  #ifdef USE_MAP
    if (bloom) vMapUv.y += 0.5;
  #endif
  #ifdef USE_COLOR
    if (leaf) {
      float tone = dot(vColor.rgb, vec3(0.2126, 0.7152, 0.0722)) / uLeafLum;
      float turn = smoothstep(other * 0.6, other * 0.6 + 0.4, uSeason.x) * uFall;
      vColor.rgb = mix(vColor.rgb, mix(uAutumnA, uAutumnB, other) * tone, turn);
      vColor.rgb *= mix(vec3(1.0), vec3(1.16, 1.2, 0.72), uSeason.z * uFall);
      if (bloom) vColor.rgb = uBloomColor * tone;
      if (twig) vColor.rgb = uTwig * tone;
    }
  #endif
}
`;
