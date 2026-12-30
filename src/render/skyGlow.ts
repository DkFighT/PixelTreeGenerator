import * as THREE from 'three';

export interface GlowSettings {
  /** Лучи, пробивающиеся между стволами и облаками крон. */
  rays: number;
  /** Ореол, острые лучики и цепочка бликов объектива. */
  flare: number;
  /** Звёзды и падающие звёзды на ночном небе. */
  stars: number;
}

/** Откуда светит и какого цвета свет. power: ноль, когда светило закрыто тучами. */
export interface GlowSource { dir: THREE.Vector3; color: THREE.Color; power: number; night: number; turn: number; exposure: number; haze: number }

/** Лучи считаются в половину разрешения картинки: они размыты, а выборок на точку много. */
const HALF = 2;

const MASK_FRAGMENT = /* glsl */ `
precision highp float;
uniform highp sampler2D tDepth;
uniform int uSS;
uniform mat4 uInvProj;
uniform mat4 uCamWorld;
uniform vec2 uMask;
uniform vec3 uSunDir;
out vec4 outColor;
void main() {
  // Просвет: доля неба в клетке. Чем ближе к светилу, тем он ярче.
  ivec2 at = ivec2(gl_FragCoord.xy) * ${HALF} * uSS;
  ivec2 top = textureSize(tDepth, 0) - 1;
  float open = 0.0;
  for (int k = 0; k < 4; k++) open += step(0.9999999, texelFetch(tDepth, min(at + ivec2(k & 1, k >> 1) * uSS + uSS / 2, top), 0).r) * 0.25;
  vec4 v = uInvProj * vec4(gl_FragCoord.xy / uMask * 2.0 - 1.0, 1.0, 1.0);
  float away = acos(clamp(dot(normalize(mat3(uCamWorld) * (v.xyz / v.w)), uSunDir), -1.0, 1.0));
  outColor = vec4(open * (0.05 + 0.95 * exp(-away * 3.6)), open, 0.0, 1.0);
}`;

const RAYS_FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D tMask;
uniform vec2 uMask;
uniform vec2 uSunAt;
uniform float uDrift;
out vec4 outColor;
void main() {
  vec2 uv = gl_FragCoord.xy / uMask;
  vec2 way = uSunAt - uv;
  // Светило может быть далеко за краем кадра: дальше экрана искать просветы негде.
  way *= min(1.0, 0.85 / max(length(way), 1e-4));
  const int N = 30;
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float sum = 0.0;
  float total = 0.0;
  float weight = 1.0;
  for (int i = 0; i < N; i++) {
    vec2 p = uv + way * (float(i) + jitter) / float(N);
    sum += textureLod(tMask, clamp(p, vec2(0.0), vec2(1.0)), 0.0).r * weight;
    total += weight;
    weight *= 0.965;
  }
  // Пучки света: воздух между кронами освещён неровно, и лучи медленно переливаются.
  vec2 d = (uv - uSunAt) * vec2(uMask.x / uMask.y, 1.0);
  float a = atan(d.y, d.x);
  float beams = 0.5 + 0.28 * sin(a * 23.0 + uDrift * 0.21 + 2.0 * sin(a * 7.0)) + 0.22 * sin(a * 41.0 - uDrift * 0.33 + 1.7 * sin(a * 11.0 + 2.0));
  outColor = vec4(sum / total * mix(1.0, beams * 1.7, 0.75 * smoothstep(0.03, 0.3, length(d))), 0.0, 0.0, 1.0);
}`;

/** Вершинный шейдер последнего прохода: видимость светила считается один раз, а не в каждой точке. */
export const GLOW_VERTEX = /* glsl */ `
uniform sampler2D tMask;
uniform vec3 uSun;
flat out float vSun;
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
  vSun = 0.0;
  if (uSun.z > 0.0) {
    // Ствол закрывает солнце постепенно, поэтому проверяется кружок, а не точка.
    vec2 px = 1.0 / vec2(textureSize(tMask, 0));
    for (int i = 0; i < 12; i++) {
      float a = float(i) * 2.39996;
      vSun += textureLod(tMask, uSun.xy + vec2(cos(a), sin(a)) * sqrt(float(i) + 0.3) * 0.7 * px, 0.0).g / 12.0;
    }
    // У края кадра блик гаснет плавно.
    vec2 rim = smoothstep(vec2(-0.02), vec2(0.05), uSun.xy) * smoothstep(vec2(-0.02), vec2(0.05), 1.0 - uSun.xy);
    vSun *= rim.x * rim.y;
  }
}`;

/** Нужны uLow, ray, uCamWorld, uProj. */
export const GLOW_PARS = /* glsl */ `
uniform sampler2D tRays;
/** Место светила на экране в долях кадра; z: ноль, если оно за спиной. */
uniform vec3 uSun;
uniform vec3 uSunDir;
uniform vec3 uGlow;
/** Лучи, блики, звёзды, время. */
uniform vec4 uGlowSet;
uniform mat4 uViewProj;
uniform float uStarTurn;
uniform vec3 uMeteorA;
uniform vec3 uMeteorB;
uniform float uMeteor;
flat in float vSun;

float disc(vec2 p, vec2 at, float r) { return smoothstep(r, r * 0.8, length(p - at)); }

/** Ореол, лучики и цепочка бликов через середину кадра. p и at в крупных пикселях. */
vec3 glare(vec2 p, vec3 ray) {
  if (vSun <= 0.0 || uGlowSet.y <= 0.0) return vec3(0.0);
  float away = acos(clamp(dot(ray, uSunDir), -1.0, 1.0));
  vec2 at = uSun.xy * uLow;
  vec2 d = p - at;
  float far = length(d) / uLow.y;
  vec3 sum = uGlow * (0.85 * exp(-away * 22.0) + 0.2 * exp(-away * 5.0));
  // Лучики: два длинных крест-накрест и два коротких по диагонали. Они чуть дышат.
  float breath = 0.88 + 0.12 * sin(uGlowSet.w * 1.7);
  vec2 q = abs(d);
  vec2 s = abs(vec2(d.x + d.y, d.x - d.y)) * 0.7071;
  float cross4 = exp(-min(q.x, q.y) * 1.1) * exp(-far * 10.0);
  float cross8 = exp(-min(s.x, s.y) * 1.3) * exp(-far * 19.0);
  sum += uGlow * (cross4 * 0.9 + cross8 * 0.7) * breath;
  // Блики внутри объектива лежат на прямой от светила через середину кадра.
  vec2 axis = uLow * 0.5 - at;
  float h = uLow.y;
  vec3 chain = vec3(0.0);
  chain += vec3(1.0, 0.55, 0.25) * disc(p, at + axis * 0.55, h * 0.022);
  chain += vec3(0.35, 0.9, 0.55) * disc(p, at + axis * 0.8, h * 0.042) * 0.55;
  chain += vec3(0.4, 0.65, 1.0) * disc(p, at + axis * 1.3, h * 0.028);
  chain += vec3(1.0, 0.75, 0.4) * disc(p, at + axis * 1.62, h * 0.075) * 0.4;
  float ring = length(p - (at + axis * 2.0)) / h;
  chain += vec3(0.5, 0.6, 1.0) * smoothstep(0.03, 0.0, abs(ring - 0.12)) * 0.4;
  sum += dot(uGlow, vec3(0.333)) * chain * 0.085 * smoothstep(0.0, 0.25, length(axis) / h);
  return sum * vSun * uGlowSet.y;
}

vec3 starHash(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}

vec2 onScreen(vec3 dir) {
  vec4 c = uViewProj * vec4(dir, 0.0);
  return c.w > 0.0 ? (c.xy / c.w * 0.5 + 0.5) * uLow : vec2(-1e4);
}

/** Звёзды живут в клетках небесного куба. Каждая занимает ровно один крупный пиксель, поэтому при повороте камеры не мерцает. */
vec3 starlight(ivec2 low, vec3 ray) {
  float c0 = cos(uStarTurn);
  float s0 = sin(uStarTurn);
  vec3 r = vec3(c0 * ray.x - s0 * ray.z, ray.y, s0 * ray.x + c0 * ray.z);
  vec3 a = abs(r);
  int face = a.y > a.x && a.y > a.z ? 1 : a.x > a.z ? 0 : 2;
  float major = r[face];
  vec2 uv = (face == 0 ? r.yz : face == 1 ? r.xz : r.xy) / abs(major);
  const float CELLS = 17.0;
  vec2 near = floor(uv * CELLS - 0.5);
  vec3 sum = vec3(0.0);
  for (int k = 0; k < 4; k++) {
    vec2 cell = near + vec2(k & 1, k >> 1);
    vec3 h = starHash(vec3(cell + 50.0, float(face) * 7.0 + (major > 0.0 ? 3.0 : 0.0)));
    vec2 spot = (cell + 0.15 + 0.7 * h.xy) / CELLS;
    vec3 dir = face == 0 ? vec3(sign(major), spot) : face == 1 ? vec3(spot.x, sign(major), spot.y) : vec3(spot, sign(major));
    dir = vec3(c0 * dir.x + s0 * dir.z, dir.y, -s0 * dir.x + c0 * dir.z);
    ivec2 gap = abs(low - ivec2(floor(onScreen(dir))));
    int reach = max(gap.x, gap.y);
    if (reach > 3 || min(gap.x, gap.y) > 0) continue;
    // Ярких звёзд мало, тусклых много. Яркие вспыхивают крестиком.
    float size = pow(h.z, 5.0);
    float twinkle = 0.6 + 0.4 * sin(uGlowSet.w * (1.5 + 3.0 * h.x) + h.y * 40.0) * sin(uGlowSet.w * 0.7 + h.z * 90.0);
    float light = reach == 0 ? 0.35 + 2.2 * size : size * twinkle * (reach == 1 ? 0.9 : reach == 2 ? 0.4 : 0.15) * step(0.35, size);
    vec3 tone = mix(vec3(0.7, 0.82, 1.0), vec3(1.0, 0.85, 0.66), fract(h.x * 13.7));
    sum += tone * light * twinkle;
  }
  if (uMeteor > 0.0) {
    vec2 p = vec2(low) + 0.5;
    vec2 head = onScreen(uMeteorA);
    vec2 tail = onScreen(uMeteorB);
    vec2 run = tail - head;
    float t = clamp(dot(p - head, run) / max(dot(run, run), 1e-3), 0.0, 1.0);
    sum += vec3(0.85, 0.92, 1.0) * step(length(p - head - run * t), 0.75) * (1.0 - t) * (1.0 - t) * uMeteor * 2.6;
  }
  return sum;
}
`;

type Pass = (material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null) => void;

/** Свет с неба, видимый в воздухе и в объективе. Считается по готовому кадру и не зависит от числа деревьев. */
export class SkyGlow {
  private readonly mask = new THREE.WebGLRenderTarget(4, 4, { depthBuffer: false });
  private readonly rays = new THREE.WebGLRenderTarget(4, 4, { depthBuffer: false });
  private readonly maskPass: THREE.ShaderMaterial;
  private readonly raysPass: THREE.ShaderMaterial;
  readonly uniforms;
  settings: GlowSettings = { rays: 1, flare: 1, stars: 1 };
  source: GlowSource | null = null;
  private meteorAge = -6;
  private readonly from = new THREE.Vector3();
  private readonly to = new THREE.Vector3();

  constructor(vertex: string, depth: THREE.DepthTexture, shared: { uSS: { value: unknown }; uInvProj: { value: unknown }; uCamWorld: { value: unknown } }) {
    this.uniforms = {
      tRays: { value: this.rays.texture }, tMask: { value: this.mask.texture },
      uSun: { value: new THREE.Vector3() }, uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uGlow: { value: new THREE.Color(0, 0, 0) },
      uGlowSet: { value: new THREE.Vector4() }, uViewProj: { value: new THREE.Matrix4() }, uStarTurn: { value: 0 },
      uMeteorA: { value: new THREE.Vector3() }, uMeteorB: { value: new THREE.Vector3() }, uMeteor: { value: 0 },
    };
    const size = { value: new THREE.Vector2() };
    const make = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>) =>
      new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: vertex, fragmentShader, uniforms, depthTest: false, depthWrite: false });
    this.maskPass = make(MASK_FRAGMENT, { tDepth: { value: depth }, uSS: shared.uSS, uInvProj: shared.uInvProj, uCamWorld: shared.uCamWorld, uMask: size, uSunDir: this.uniforms.uSunDir });
    this.raysPass = make(RAYS_FRAGMENT, { tMask: this.uniforms.tMask, uMask: size, uSunAt: { value: new THREE.Vector2() }, uDrift: { value: 0 } });
  }

  /** Время идёт: звёзды мерцают, изредка одна падает. */
  update(dt: number): void {
    const { uGlowSet, uMeteor, uMeteorA, uMeteorB } = this.uniforms;
    uGlowSet.value.w = (uGlowSet.value.w + dt) % 3600;
    uMeteor.value = 0;
    if (!this.source?.night || this.settings.stars <= 0) return;
    this.meteorAge += dt;
    const LIFE = 0.9;
    if (this.meteorAge > LIFE) {
      // Следующая через десяток-другой секунд, всегда в той стороне, куда смотрит камера.
      this.meteorAge = -8 - Math.random() * 16;
      const side = (Math.random() - 0.5) * 0.7;
      this.from.set(side, 0.16 + Math.random() * 0.14, -1).normalize();
      this.to.copy(this.from).add(new THREE.Vector3((Math.random() < 0.5 ? -1 : 1) * (0.18 + Math.random() * 0.14), -0.05 - Math.random() * 0.08, 0)).normalize();
      const flat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.yaw);
      this.from.applyQuaternion(flat);
      this.to.applyQuaternion(flat);
    }
    if (this.meteorAge < 0) return;
    const t = this.meteorAge / LIFE;
    uMeteorA.value.lerpVectors(this.from, this.to, t).normalize();
    uMeteorB.value.lerpVectors(this.from, this.to, Math.max(0, t - 0.35)).normalize();
    uMeteor.value = Math.sin(Math.PI * Math.min(1, t * 1.05));
  }

  private yaw = 0;

  /** Готовит лучи для кадра. on: false для спрайтов, там неба нет. */
  render(pass: Pass, camera: THREE.PerspectiveCamera, w: number, h: number, on: boolean): void {
    const { source: s, settings } = this;
    const u = this.uniforms;
    const set = u.uGlowSet.value;
    set.set(0, 0, 0, set.w);
    u.uSun.value.z = 0;
    if (!on || !s) return;
    const d = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 2).negate();
    this.yaw = Math.atan2(-d.x, -d.z);
    // Звёздам важно только направление, поэтому сдвиг камеры из матрицы убран.
    const turn = camera.matrixWorldInverse.clone().setPosition(0, 0, 0);
    u.uViewProj.value.multiplyMatrices(camera.projectionMatrix, turn);
    u.uStarTurn.value = s.turn;
    set.z = settings.stars * s.night;
    const facing = d.dot(s.dir);
    const front = THREE.MathUtils.smoothstep(facing, 0.12, 0.6) * s.power;
    if (front <= 0.001 || (settings.rays <= 0 && settings.flare <= 0)) return;
    const at = s.dir.clone().transformDirection(turn);
    const clip = new THREE.Vector4(at.x, at.y, at.z, 0).applyMatrix4(camera.projectionMatrix);
    u.uSun.value.set((clip.x / clip.w) * 0.5 + 0.5, (clip.y / clip.w) * 0.5 + 0.5, 1);
    u.uSunDir.value.copy(s.dir);
    // Яркость задаётся на экране: небеса сняты с разной выдержкой, и абсолютные числа у них несравнимы.
    u.uGlow.value.copy(s.color).multiplyScalar(front / Math.max(1e-6, s.exposure));
    // Ночью глаз ждёт темноты, и лучи луны скромнее.
    set.x = settings.rays * (1 - 0.4 * s.night) * (0.7 + Math.min(1.3, s.haze));
    set.y = settings.flare;
    const [mw, mh] = [Math.max(4, Math.ceil(w / HALF)), Math.max(4, Math.ceil(h / HALF))];
    for (const t of [this.mask, this.rays]) if (t.width !== mw || t.height !== mh) t.setSize(mw, mh);
    this.maskPass.uniforms.uMask.value.set(mw, mh);
    this.raysPass.uniforms.uSunAt.value.set(u.uSun.value.x, u.uSun.value.y);
    this.raysPass.uniforms.uDrift.value = set.w;
    pass(this.maskPass, this.mask);
    if (set.x > 0) pass(this.raysPass, this.rays);
  }
}
