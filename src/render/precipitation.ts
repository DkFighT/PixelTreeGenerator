import * as THREE from 'three';
import { Rng } from '../core/random';

const COUNT = 7000;

const VERTEX = /* glsl */ `
attribute vec4 aSeed;
uniform vec3 uCenter;
uniform vec3 uBox;
uniform vec3 uDrift;
uniform vec3 uAlong;
uniform float uClock;
uniform float uSnow;
uniform float uPixel;
varying float vFade;
void main() {
  // Объём с каплями бесконечно повторяется в пространстве, поэтому капли не едут за камерой.
  vec3 p = aSeed.xyz * uBox + uDrift * mix(0.8, 1.2, aSeed.w);
  if (uSnow > 0.5) p += vec3(sin(uClock * 1.3 + aSeed.w * 40.0), 0.0, cos(uClock * 1.1 + aSeed.w * 60.0)) * 0.35;
  p = mod(p - uCenter + uBox * 0.5, uBox) - uBox * 0.5;
  vec3 edge = abs(p) / (uBox * 0.5);
  vFade = 1.0 - smoothstep(0.75, 1.0, max(edge.x, max(edge.y, edge.z)));
  p += uCenter;
  vec3 view = cameraPosition - p;
  float dist = length(view);
  float px = uPixel * dist;
  vec3 side = normalize(cross(uAlong, view));
  if (uSnow > 0.5) {
    float s = max(0.045 * (0.7 + aSeed.w), px * 0.9);
    vec3 up = normalize(cross(view, side));
    p += (side * position.x + up * (position.y - 0.5)) * s;
  } else {
    p += side * position.x * max(0.012, px * 0.55) - uAlong * position.y * (0.5 + 0.35 * aSeed.w);
  }
  if (dist < 1.0) vFade = 0.0;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;

const FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uAlpha;
varying float vFade;
void main() { gl_FragColor = vec4(uColor, uAlpha * vFade); }`;

/** Дождь и снегопад: один набор частиц вокруг камеры, движение целиком на видеокарте. */
export class Precipitation {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly velocity = new THREE.Vector3();

  constructor() {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    const rng = new Rng(5150);
    g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(Float32Array.from({ length: COUNT * 4 }, () => rng.next()), 4));
    const u = (value: unknown) => ({ value });
    const m = new THREE.ShaderMaterial({
      vertexShader: VERTEX, fragmentShader: FRAGMENT, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: {
        uCenter: u(new THREE.Vector3()), uBox: u(new THREE.Vector3(56, 34, 56)), uDrift: u(new THREE.Vector3()), uAlong: u(new THREE.Vector3(0, -1, 0)),
        uClock: u(0), uSnow: u(0), uPixel: u(0.001), uColor: u(new THREE.Color()), uAlpha: u(0.4),
      },
    });
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    this.mesh.visible = false;
  }

  /** bright: яркость, которая после экспозиции станет светло-серой. */
  update(dt: number, camera: THREE.PerspectiveCamera, rows: number, rain: number, snow: number, wind: THREE.Vector2, bright: number): void {
    const snowing = snow > rain;
    const amount = Math.max(rain, snow);
    this.mesh.visible = amount > 0.01;
    if (!this.mesh.visible) return;
    this.mesh.geometry.instanceCount = Math.min(COUNT, Math.round(COUNT * amount * (snowing ? 1.2 : 0.85)));
    const u = this.mesh.material.uniforms;
    this.velocity.set(wind.x * (snowing ? 3.2 : 4.5), snowing ? -1.5 : -19, wind.y * (snowing ? 3.2 : 4.5));
    (u.uDrift.value as THREE.Vector3).addScaledVector(this.velocity, dt);
    (u.uAlong.value as THREE.Vector3).copy(this.velocity).normalize();
    (u.uCenter.value as THREE.Vector3).copy(camera.position).addScaledVector(camera.getWorldDirection(new THREE.Vector3()), 20);
    u.uClock.value += dt;
    u.uSnow.value = snowing ? 1 : 0;
    u.uPixel.value = (2 * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(1, rows);
    u.uAlpha.value = snowing ? 0.9 : 0.34;
    (u.uColor.value as THREE.Color).setRGB(0.8, 0.88, 1).multiplyScalar(bright * (snowing ? 1.9 : 0.8));
  }
}

/** Вспышки и ветвистая молния. При запросе системы на уменьшение движения вспышек нет. */
export class Lightning {
  readonly bolt = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  private wait = 3;
  private age = 9;
  private readonly calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  flash = 0;

  constructor() {
    this.bolt.visible = false;
    this.bolt.frustumCulled = false;
  }

  strike(camera: THREE.Camera): void {
    this.age = 0;
    const dir = camera.getWorldDirection(new THREE.Vector3());
    const az = Math.atan2(dir.z, dir.x) + (Math.random() - 0.5) * 0.7;
    const far = 150;
    const base = new THREE.Vector3(camera.position.x + Math.cos(az) * far, 0, camera.position.z + Math.sin(az) * far);
    const side = new THREE.Vector3(-Math.sin(az), 0, Math.cos(az));
    const pos: number[] = [];
    const branch = (x: number, y: number, width: number, end: number, drift: number) => {
      while (y > end) {
        const nx = x + (Math.random() - 0.5) * 15 + drift;
        const ny = y - 5 - Math.random() * 7;
        const a = base.clone().addScaledVector(side, x).setY(y);
        const b = base.clone().addScaledVector(side, nx).setY(ny);
        const w = side.clone().multiplyScalar(width);
        const quad = [a.clone().sub(w), a.clone().add(w), b.clone().add(w), a.clone().sub(w), b.clone().add(w), b.clone().sub(w)];
        for (const v of quad) pos.push(v.x, v.y, v.z);
        if (width > 0.5 && Math.random() < 0.22) branch(nx, ny, width * 0.45, ny - 40, Math.random() < 0.5 ? -7 : 7);
        x = nx;
        y = ny;
      }
    };
    branch(0, 170, 0.75, -5, 0);
    this.bolt.geometry.dispose();
    this.bolt.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  }

  update(dt: number, camera: THREE.Camera, power: number, bright: number): void {
    this.age += dt;
    if (power > 0.05 && !this.calm.matches) {
      this.wait -= dt;
      if (this.wait <= 0) {
        this.wait = (5 + Math.random() * 9) / Math.max(0.3, power);
        this.strike(camera);
      }
    }
    const t = this.age;
    this.flash = t > 1 ? 0 : Math.exp(-t * 9) + (t > 0.16 ? 0.7 * Math.exp(-(t - 0.16) * 7) : 0);
    this.bolt.visible = t < 0.28;
    this.bolt.material.color.setRGB(0.85, 0.9, 1).multiplyScalar(bright * 45);
  }
}
