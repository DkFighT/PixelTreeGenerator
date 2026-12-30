import * as THREE from 'three';
import { Rng } from '../core/random';
import { climateUniforms, injectSurface } from './climate';
import { WIND_PARS, windUniforms } from './wind';

export interface GrassSpot { x: number; y: number; z: number; scale: number; rot: number; color: [number, number, number] }

function tuftGeometry(): THREE.BufferGeometry {
  const rng = new Rng(77);
  const pos: number[] = [];
  const col: number[] = [];
  const nor: number[] = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + rng.signed() * 0.5;
    const r = rng.range(0.03, 0.2);
    const lean = rng.range(0.1, 0.42);
    const h = rng.range(0.6, 1.1);
    const w = 0.07;
    const bx = Math.cos(a) * r;
    const bz = Math.sin(a) * r;
    const sx = -Math.sin(a) * w;
    const sz = Math.cos(a) * w;
    const mx = bx + Math.cos(a) * lean * 0.35;
    const mz = bz + Math.sin(a) * lean * 0.35;
    const quad = [
      [bx - sx, 0, bz - sz], [bx + sx, 0, bz + sz], [mx + sx * 0.7, h * 0.55, mz + sz * 0.7],
      [bx - sx, 0, bz - sz], [mx + sx * 0.7, h * 0.55, mz + sz * 0.7], [mx - sx * 0.7, h * 0.55, mz - sz * 0.7],
      [mx - sx * 0.7, h * 0.55, mz - sz * 0.7], [mx + sx * 0.7, h * 0.55, mz + sz * 0.7], [bx + Math.cos(a) * lean, h, bz + Math.sin(a) * lean],
    ];
    for (const [x, y, z] of quad) {
      pos.push(x, y, z);
      nor.push(0, 1, 0);
      const s = 0.6 + 1.05 * y;
      col.push(s, s, s * 0.92);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g;
}

export class Grass {
  readonly mesh: THREE.InstancedMesh;

  constructor(private readonly capacity: number) {
    const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, side: THREE.DoubleSide });
    material.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, windUniforms, climateUniforms);
      s.vertexShader = s.vertexShader
        .replace('#include <common>', `#include <common>\n${WIND_PARS}\nuniform vec4 uSeason;`)
        .replace('#include <begin_vertex>', /* glsl */ `#include <begin_vertex>
          {
            vec4 root = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
            float power = uWind.z * windGust(root.xz);
            float bend = position.y * position.y * power;
            float t = beat(2.6) + dot(root.xz, vec2(0.9, 0.7));
            vec3 push = vec3(uWind.x, 0.0, uWind.y) * (0.3 + 0.28 * sin(t)) + vec3(-uWind.y, 0.0, uWind.x) * 0.16 * uTurb * sin(t * 1.4);
            mat3 basis = mat3(instanceMatrix);
            transformed += transpose(basis) * push * bend / length(basis[0]);
            // Под снегом торчат только верхушки, а весной среди травы распускаются цветы.
            transformed *= 1.0 - 0.6 * uSeason.w;
            vColor.rgb *= 1.0 + 0.4 * windShade(root.xz) * position.y;
            float lot = fract(sin(dot(root.xz, vec2(12.9898, 78.233))) * 43758.5453);
            if (position.y > 0.62 && lot < 0.012 + 0.13 * uSeason.z && uSeason.x < 0.5) {
              float kind = fract(lot * 391.7);
              vColor.rgb = kind < 0.4 ? vec3(0.95, 0.92, 0.86) : kind < 0.7 ? vec3(0.95, 0.72, 0.12) : vec3(0.72, 0.3, 0.62);
            }
          }`);
      // Трава освещается как земля под ней, без чёрной изнанки.
      s.fragmentShader = s.fragmentShader.replace('#include <normal_fragment_begin>', 'vec3 normal = normalize(vNormal);\nvec3 nonPerturbedNormal = normal;');
      injectSurface(s, { plants: true });
    };
    material.customProgramCacheKey = () => 'grass';
    this.mesh = new THREE.InstancedMesh(tuftGeometry(), material, capacity);
    this.mesh.setColorAt(0, new THREE.Color(1, 1, 1));
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
  }

  fill(spots: Iterable<GrassSpot>): void {
    const m = this.mesh.instanceMatrix.array as Float32Array;
    const c = this.mesh.instanceColor!.array as Float32Array;
    let n = 0;
    for (const s of spots) {
      if (n >= this.capacity) break;
      const cos = Math.cos(s.rot) * s.scale;
      const sin = Math.sin(s.rot) * s.scale;
      m.set([cos, 0, -sin, 0, 0, s.scale, 0, 0, sin, 0, cos, 0, s.x, s.y, s.z, 1], n * 16);
      c.set(s.color, n * 3);
      n++;
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor!.needsUpdate = true;
  }
}
