import * as THREE from 'three';
import { climateUniforms } from './climate';
import { windUniforms } from './wind';

/** Плоскость со сгущением к центру: на одном огромном квадрате координаты волн теряют точность и дрожат. */
export function waterGeometry(): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(1, 1, 40, 40).rotateX(-Math.PI / 2);
  const p = g.getAttribute('position');
  const squeeze = (v: number) => Math.sign(v) * (Math.abs(v) * 2) ** 3 * 0.5;
  for (let i = 0; i < p.count; i++) p.setXYZ(i, squeeze(p.getX(i)), 0, squeeze(p.getZ(i)));
  return g;
}

export function waterMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: '#1f4a4e', roughness: 0.09, metalness: 0, transparent: true, opacity: 0.86 });
  m.onBeforeCompile = (s) => {
    s.uniforms.uTime = windUniforms.uTime;
    s.uniforms.uWind = windUniforms.uWind;
    s.uniforms.uSeason = climateUniforms.uSeason;
    s.uniforms.uWet = climateUniforms.uWet;
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSea;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSea = (modelMatrix * vec4(position, 1.0)).xyz;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', /* glsl */ `#include <common>
        varying vec3 vSea;
        uniform float uTime;
        uniform vec4 uWind;
        uniform vec4 uSeason;
        uniform float uWet;
        vec2 seaSlope = vec2(0.0);
        float seaLost = 0.0;
        // Волна, которая мельче пикселя, вместо движения даёт мерцание. Она гаснет, а её вклад уходит в матовость.
        void wave(vec2 dir, float k, float speed, float height, vec2 px, vec2 py) {
          float phase = max(abs(dot(px, dir)), abs(dot(py, dir))) * k;
          float keep = 1.0 - smoothstep(0.35, 1.3, phase);
          seaSlope += dir * height * keep * cos(dot(vSea.xz, dir) * k + uTime * speed);
          seaLost += height * height * (1.0 - keep * keep);
        }`)
      .replace('#include <roughnessmap_fragment>', /* glsl */ `#include <roughnessmap_fragment>
        // Зимой вода замерзает: светлее, матовее и без волн.
        float ice = smoothstep(0.45, 0.95, uSeason.w);
        diffuseColor = mix(diffuseColor, vec4(0.5, 0.62, 0.7, 0.97), ice);
        {
          // Картинка собирается из крупных пикселей, поэтому след одной выборки берётся с запасом.
          vec2 px = dFdx(vSea.xz) * 2.0;
          vec2 py = dFdy(vSea.xz) * 2.0;
          float amp = (0.018 + 0.05 * min(uWind.z, 2.5)) * (1.0 - ice);
          // Пологая зыбь остаётся видна и вдали.
          wave(vec2(0.6, 0.8), 0.21, 0.32, amp * 0.3, px, py);
          wave(vec2(0.94, -0.34), 0.47, 0.55, amp * 0.4, px, py);
          wave(vec2(0.8, 0.6), 1.6, 1.3, amp, px, py);
          wave(vec2(-0.5, 0.86), 2.7, 1.9, amp, px, py);
          wave(vec2(0.97, -0.2), 4.3, -2.4, amp, px, py);
          // Рябь от капель.
          float drop = 1.0 - smoothstep(0.35, 1.3, max(length(px), length(py)) * 9.0);
          seaSlope += amp * uWet * 1.6 * drop * vec2(cos(vSea.x * 9.0 + sin(vSea.z * 7.0 + uTime * 9.0) * 2.0), cos(vSea.z * 9.5 + sin(vSea.x * 8.0 - uTime * 8.0) * 2.0));
          roughnessFactor = sqrt(roughnessFactor * roughnessFactor + min(0.12, seaLost * 2.0));
        }
        roughnessFactor = mix(roughnessFactor, 0.34, ice);`)
      .replace('#include <normal_fragment_begin>', /* glsl */ `
        vec3 normal = normalize((viewMatrix * vec4(normalize(vec3(-seaSlope.x, 1.0, -seaSlope.y)), 0.0)).xyz);
        vec3 nonPerturbedNormal = normal;`);
  };
  m.customProgramCacheKey = () => 'water';
  return m;
}
