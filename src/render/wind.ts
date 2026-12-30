import * as THREE from 'three';
import { climateUniforms, LEAF_SEASON_GLSL, LEAF_SEASON_PARS } from './climate';

export interface WindSettings {
  strength: number;
  direction: number;
  speed: number;
  gusts: number;
  turbulence: number;
}

/** Единые для всей сцены значения ветра: материалы ссылаются на одни и те же объекты. */
export const windUniforms = {
  uTime: { value: 0 },
  uWind: { value: new THREE.Vector4(1, 0, 0.4, 0.5) },
  uTurb: { value: 0.5 },
  /** Длина цикла в секундах для спрайт-листа, 0 в обычном режиме. */
  uLoop: { value: 0 },
};

/** gale: во сколько раз погода усиливает ветер. */
export function applyWind(w: WindSettings, gale = 1): void {
  const a = (w.direction * Math.PI) / 180;
  windUniforms.uWind.value.set(Math.cos(a), Math.sin(a), w.strength * gale, w.gusts);
  windUniforms.uTurb.value = w.turbulence;
}

export const WIND_PARS = /* glsl */ `
uniform float uTime;
uniform vec4 uWind;
uniform float uTurb;
uniform float uLoop;

// При uLoop > 0 все частоты округляются до целого числа колебаний за цикл, и анимация замыкается без рывка.
float beat(float speed) {
  if (uLoop <= 0.0) return uTime * speed;
  return uTime * max(1.0, floor(speed * uLoop / 6.2831853 + 0.5)) * 6.2831853 / uLoop;
}

float windGust(vec2 at) {
  // Порывы бегут по сцене в сторону ветра, поэтому лес качается волнами.
  float run = dot(at, uWind.xy);
  float slow = sin(beat(0.55) - run * 0.07) * 0.6 + sin(beat(1.23) - run * 0.13 + 1.7) * 0.4;
  return max(0.12, 1.0 + uWind.w * slow);
}

// Полоса ветра по траве и кронам: листья поворачиваются светлой стороной. Издалека ветер виден именно так.
float windShade(vec2 at) {
  float run = dot(at, uWind.xy);
  float side = dot(at, vec2(-uWind.y, uWind.x));
  float w = sin(beat(0.95) - run * 0.052 + 1.7 * sin(side * 0.023 + run * 0.011)) * 0.7 + sin(beat(1.6) - run * 0.11 + side * 0.06) * 0.3;
  return (smoothstep(0.1, 0.95, w) - 0.28) * min(1.0, 0.25 + uWind.z * 0.75) * step(0.01, uWind.z);
}
`;

const TREE_PARS = /* glsl */ `
${WIND_PARS}
attribute vec4 aWind;
attribute vec2 aFlutter;
uniform vec3 uFlex;
uniform float uTreeH;

vec3 treeWind(vec3 p, vec2 origin) {
  float power = uWind.z * windGust(origin);
  float seed = dot(origin, vec2(0.37, 0.71));
  vec3 along = vec3(uWind.x, 0.0, uWind.y);
  vec3 across = vec3(-uWind.y, 0.0, uWind.x);

  float h = max(p.y, 0.0) / uTreeH;
  float sway = power * uFlex.x * h * h * uTreeH;
  vec3 o = along * sway * (0.07 + 0.045 * sin(beat(1.25) + seed));
  o += across * sway * 0.028 * uTurb * sin(beat(0.93) + seed * 1.7);
  o.y -= sway * sway * 0.006 / uTreeH;

  float b1 = aWind.x * uFlex.y * power;
  o += along * b1 * (0.09 + 0.10 * sin(beat(1.9) + aWind.y + seed));
  o.y += b1 * 0.13 * sin(beat(2.35) + aWind.y * 1.7 + seed);
  o += across * b1 * 0.11 * uTurb * sin(beat(1.63) + aWind.y * 2.3);

  float b2 = aWind.z * uFlex.y * power;
  o += along * b2 * (0.16 + 0.17 * sin(beat(2.9) + aWind.w + seed));
  o.y += b2 * 0.18 * sin(beat(3.4) + aWind.w * 1.9);
  o += across * b2 * 0.2 * uTurb * sin(beat(2.6) + aWind.w * 2.7);

  float f = aFlutter.x * uFlex.z * min(power, 1.6);
  float rate = 5.0 + 3.0 * uTurb;
  float ph = aFlutter.y;
  o += f * vec3(sin(beat(rate) + ph), 0.8 * sin(beat(rate * 1.31) + ph * 1.31 + 1.1), cos(beat(rate * 0.87) + ph * 0.87)) * (0.14 + 0.12 * uTurb);
  return o;
}
`;

const TREE_VERTEX = /* glsl */ `
#include <begin_vertex>
{
  #ifdef USE_INSTANCING
    mat4 toWorld = modelMatrix * instanceMatrix;
  #else
    mat4 toWorld = modelMatrix;
  #endif
  mat3 basis = mat3(toWorld);
  float s2 = dot(basis[0], basis[0]);
  // Смещение считается в мировых осях и возвращается в локальные оси экземпляра.
  vec3 blown = treeWind(transformed, toWorld[3].xz);
  FAR_BOOST
  transformed += (transpose(basis) * blown) / sqrt(s2);
}
`;

/** Вдали обычное качание меньше пикселя, поэтому размах растёт с расстоянием. Теням это не нужно: у них своя камера. */
const FAR_BOOST = 'blown *= 1.0 + 1.6 * smoothstep(60.0, 260.0, distance(toWorld[3].xyz, cameraPosition));';
const CROWN_SHADE = /* glsl */ `
#ifdef USE_COLOR
{
  #ifdef USE_INSTANCING
    vec3 trunkAt = (modelMatrix * instanceMatrix)[3].xyz;
  #else
    vec3 trunkAt = modelMatrix[3].xyz;
  #endif
  vColor.rgb *= 1.0 + 0.34 * windShade(trunkAt.xz) * smoothstep(70.0, 200.0, distance(trunkAt, cameraPosition));
}
#endif
`;

export interface TreeUniforms {
  uFlex: { value: THREE.Vector3 };
  uTreeH: { value: number };
}

export interface LeafUniforms {
  uFall: { value: number };
  uBloom: { value: number };
  uLeafLum: { value: number };
  uAutumnA: { value: THREE.Color };
  uAutumnB: { value: THREE.Color };
  uBloomColor: { value: THREE.Color };
  uTwig: { value: THREE.Color };
}

/** leaf задан у листвы: вместе с ветром она получает смену времён года. */
export function injectTreeWind(shader: THREE.WebGLProgramParametersWithUniforms, own: TreeUniforms, leaf?: LeafUniforms, shadow = false): void {
  Object.assign(shader.uniforms, windUniforms, own);
  if (leaf) Object.assign(shader.uniforms, climateUniforms, leaf);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${TREE_PARS}${leaf ? LEAF_SEASON_PARS : ''}`)
    .replace('#include <begin_vertex>', TREE_VERTEX.replace('FAR_BOOST', shadow ? '' : FAR_BOOST) + (leaf ? LEAF_SEASON_GLSL + (shadow ? '' : CROWN_SHADE) : ''));
}
