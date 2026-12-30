import * as THREE from 'three';
import { climateUniforms, injectSurface } from './climate';

export interface LeafOrigin { x: number; y: number; z: number; color: readonly [number, number, number] }
export interface LeafSource {
  /** Случайный лист, готовый упасть, или null, если рядом нет листопадных деревьев. */
  shed(): LeafOrigin | null;
  ground(x: number, z: number): number;
}

const CAPACITY = 900;
interface Flake { x: number; y: number; z: number; age: number; rest: number; spin: number; phase: number; sink: number; size: number }

/** Падающие листья: отрываются от настоящих крон, кружатся, сносятся ветром и ложатся на землю. */
export class LeafFall {
  readonly mesh: THREE.InstancedMesh;
  private readonly flakes: Flake[] = [];
  private debt = 0;
  private readonly dummy = new THREE.Object3D();

  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, -0.7, 0.42, 0.08, 0, 0, 0, 0.7, -0.42, 0.08, 0], 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
    g.setIndex([0, 2, 1, 0, 3, 2]);
    const m = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.8 });
    m.onBeforeCompile = (s) => injectSurface(s);
    m.customProgramCacheKey = () => 'leaf-fall';
    this.mesh = new THREE.InstancedMesh(g, m, CAPACITY);
    this.mesh.setColorAt(0, new THREE.Color());
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.count = 0;
  }

  clear(): void {
    this.flakes.length = 0;
    this.mesh.count = 0;
  }

  /** pixel: размер пикселя картинки на расстоянии метра, чтобы лист не становился тоньше точки. */
  update(dt: number, rate: number, wind: THREE.Vector2, source: LeafSource, eye: THREE.Vector3, pixel: number): void {
    const f = this.flakes;
    const c = this.mesh.instanceColor!.array as Float32Array;
    this.debt = Math.min(40, this.debt + rate * (70 + 60 * wind.length()) * dt);
    while (this.debt >= 1) {
      this.debt--;
      if (f.length >= CAPACITY) break;
      const o = source.shed();
      if (!o) break;
      c.set(o.color, f.length * 3);
      f.push({ x: o.x, y: o.y, z: o.z, age: 0, rest: 0, spin: 1 + Math.random() * 3, phase: Math.random() * 6.28, sink: 0.7 + Math.random() * 0.7, size: 0.12 + Math.random() * 0.09 });
    }
    const m = this.mesh.instanceMatrix.array as Float32Array;
    const d = this.dummy;
    for (let i = 0; i < f.length; i++) {
      const k = f[i];
      k.age += dt;
      const floor = source.ground(k.x, k.z) + 0.05;
      if (k.y > floor) {
        const t = k.age * k.spin + k.phase;
        k.x += (wind.x * 1.9 + Math.sin(t) * 0.7) * dt;
        k.z += (wind.y * 1.9 + Math.cos(t * 0.8) * 0.7) * dt;
        k.y = Math.max(floor, k.y - k.sink * (1 + 0.45 * Math.sin(t * 2)) * dt);
        d.rotation.set(Math.sin(t) * 0.9, t * 0.7, Math.cos(t * 1.3) * 0.9);
      } else {
        k.rest += dt;
        d.rotation.set(0.1, k.phase, 0.1);
      }
      const gone = k.rest > 9 || k.age > 60;
      if (gone) {
        const last = f.pop()!;
        if (i < f.length) {
          f[i] = last;
          c.copyWithin(i * 3, f.length * 3, f.length * 3 + 3);
          i--;
        }
        continue;
      }
      d.position.set(k.x, k.y, k.z);
      const near = Math.max(k.size, d.position.distanceTo(eye) * pixel * 0.9);
      d.scale.setScalar(near * Math.min(1, (9 - k.rest) / 1.5));
      d.updateMatrix();
      d.matrix.toArray(m, i * 16);
    }
    this.mesh.count = f.length;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor!.needsUpdate = true;
  }
}

/** Цвет падающего листа с учётом осени. */
export function shedColor(base: readonly [number, number, number], a: THREE.Color, b: THREE.Color, fall: number): [number, number, number] {
  const turn = climateUniforms.uSeason.value.x * fall;
  const r = Math.random();
  const mix = (x: number, p: number, q: number) => x + (p + (q - p) * r - x) * turn;
  return [mix(base[0], a.r, b.r), mix(base[1], a.g, b.g), mix(base[2], a.b, b.b)];
}
