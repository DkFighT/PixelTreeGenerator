import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { Rng } from '../core/random';
import { climateUniforms, injectSurface } from './climate';
import { CulledBatch, ORDER, type View } from './culling';
import { WIND_PARS, windUniforms } from './wind';

export interface GrassSpot { x: number; y: number; z: number; scale: number; rot: number; color: [number, number, number] }

/** simple: травинка одним треугольником. Издалека изгиб мельче пикселя. */
function tuftGeometry(simple = false): THREE.BufferGeometry {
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
    const quad = simple ? [
      [bx - sx * 1.2, 0, bz - sz * 1.2], [bx + sx * 1.2, 0, bz + sz * 1.2], [bx + Math.cos(a) * lean * 0.9, h, bz + Math.sin(a) * lean * 0.9],
    ] : [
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
  // Общие вершины считаются один раз: у травинки их пять вместо девяти.
  return mergeVertices(g);
}

export class Grass {
  readonly group = new THREE.Group();
  private readonly mesh: THREE.InstancedMesh;
  private readonly batch: CulledBatch;

  constructor(capacity: number) {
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
    this.mesh.receiveShadow = true;
    this.mesh.renderOrder = ORDER.grass;
    this.batch = new CulledBatch(this.mesh, capacity, 9, 0.8, tuftGeometry(true), 20);
    this.group.add(...this.batch.meshes);
    this.group.matrixAutoUpdate = this.mesh.matrixAutoUpdate = false;
  }

  private readonly pose = new Float32Array(16);
  private work: Iterator<GrassSpot | null> | null = null;

  /** Сажает всю траву сразу. */
  fill(spots: Iterable<GrassSpot | null>): void {
    this.start(spots);
    this.advance(Infinity);
  }

  /** Начинает пересадку по частям: пока она идёт, на экране остаётся прежняя трава. */
  start(spots: Iterable<GrassSpot | null>): void {
    this.batch.clear();
    this.work = spots[Symbol.iterator]();
  }

  get busy(): boolean {
    return this.work !== null;
  }

  /** Сажает не дольше budget миллисекунд. true, когда новая трава готова. */
  advance(budget: number): boolean {
    if (!this.work) return false;
    const stop = performance.now() + budget;
    for (let n = 1; ; n++) {
      const { value: s, done } = this.work.next();
      if (done) break;
      if (s) {
        const cos = Math.cos(s.rot) * s.scale;
        const sin = Math.sin(s.rot) * s.scale;
        const m = this.pose;
        m[0] = m[10] = cos;
        m[2] = -sin;
        m[8] = sin;
        m[5] = s.scale;
        m[12] = s.x;
        m[13] = s.y;
        m[14] = s.z;
        m[15] = 1;
        if (!this.batch.put(m, s.color)) break;
      }
      if (n % 64 === 0 && performance.now() >= stop) return false;
    }
    this.work = null;
    this.batch.seal();
    return true;
  }

  cull(view: View): void {
    this.batch.cull(view);
  }
}
