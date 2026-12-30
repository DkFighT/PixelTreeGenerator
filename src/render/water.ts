import * as THREE from 'three';
import { smoothstep } from '../core/random';
import { climateUniforms } from './climate';
import { Surf, SURF_PARS, type Seabed } from './surf';
import { windUniforms } from './wind';

/** Сетка со сгущением под камерой: вблизи шаг меньше метра, поэтому волны поднимаются по-настоящему. */
function waterGeometry(cells: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(1, 1, cells, cells).rotateX(-Math.PI / 2);
  const p = g.getAttribute('position');
  const squeeze = (v: number) => (Math.sinh(v * 2 * 5.2) / Math.sinh(5.2)) * 0.5;
  for (let i = 0; i < p.count; i++) p.setXYZ(i, squeeze(p.getX(i)), 0, squeeze(p.getZ(i)));
  return g;
}

/** Вода и дождь рисуются вторым проходом: воде нужна готовая картинка всего остального. */
export const WATER_LAYER = 1;

/** Общее для всей воды: кадр без неё (в альфе расстояние вдоль взгляда), проекция камеры и дымка. */
export const waterUniforms = {
  tUnder: { value: null as THREE.Texture | null },
  uProj: { value: new THREE.Matrix4() },
  uHaze: { value: 0 },
};

export interface WaterLook { clarity: number; reflect: number; caustics: number; waves: number; surf: number }

const PARS = /* glsl */ `
varying vec3 vSea;
uniform float uTime;
uniform vec4 uWind;
uniform vec4 uSeason;
uniform float uWet;
uniform highp sampler2D tUnder;
uniform mat4 uProj;
uniform float uHaze;
/** Мутность, сила отражений, каустики и волн. */
uniform vec4 uLook;
${SURF_PARS}
float seaFoam = 0.0;
vec2 seaSlope = vec2(0.0);
/** Наклон без мелкой ряби: по нему ищется отражение, иначе луч каждый кадр попадал бы в другую точку берега. */
vec2 seaBroad = vec2(0.0);
float seaLost = 0.0;
/** Где на волне точка: больше нуля на гребне, меньше во впадине. */
float seaCrest = 0.0;
float seaIce = 0.0;
float seaPixel = 0.0;

/** Цвет кадра со сглаживанием: при сдвиге на долю пикселя он меняется плавно, а не скачком. */
vec3 underColor(vec2 uv) {
  vec2 size = vec2(textureSize(tUnder, 0));
  vec2 p = clamp(uv * size - 0.5, vec2(0.0), size - 1.001);
  ivec2 i = ivec2(p);
  vec2 f = p - vec2(i);
  ivec2 top = ivec2(size) - 1;
  vec3 a = mix(texelFetch(tUnder, i, 0).rgb, texelFetch(tUnder, min(i + ivec2(1, 0), top), 0).rgb, f.x);
  vec3 b = mix(texelFetch(tUnder, min(i + ivec2(0, 1), top), 0).rgb, texelFetch(tUnder, min(i + ivec2(1, 1), top), 0).rgb, f.x);
  return mix(a, b, f.y);
}

vec2 seaHash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.xx + q.yz) * q.zy);
}

/** Два независимых плавных шума. Узор не повторяется нигде. */
vec2 seaNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(seaHash(i), seaHash(i + vec2(1.0, 0.0)), f.x), mix(seaHash(i + vec2(0.0, 1.0)), seaHash(i + vec2(1.0, 1.0)), f.x), f.y);
}

/**
 * Рябь: волны от полутора десятков метров до полуметра расходятся веером по ветру. Гребни острые, впадины пологие.
 * Сумма ровных синусоид всегда складывается в решётку, похожую на плитку. Поэтому у каждой волны фаза и высота
 * плывут по шуму: гребни живут группами по два-три, рвутся и затухают в случайных местах.
 * Волна, которая мельче пикселя, вместо движения даёт мерцание. Она гаснет, а её вклад уходит в матовость.
 */
void ripples(float amp, vec2 px, vec2 py) {
  float course = atan(uWind.y, uWind.x);
  vec2 p = vSea.xz;
  float k = 0.42;
  // Длинные волны слабее коротких: сами по себе они видны лишь как размытые пятна.
  float weight = 0.4;
  float total = 0.0;
  for (int i = 0; i < 10; i++) {
    float n = float(i);
    float turn = course + 0.95 * sin(n * 2.4 + 0.6);
    vec2 dir = vec2(cos(turn), sin(turn));
    float keep = 1.0 - smoothstep(0.45, 1.6, max(abs(dot(px, dir)), abs(dot(py, dir))) * k);
    if (keep > 0.0) {
      float pace = uTime * 1.7 * sqrt(k);
      // Группа волн движется вдвое медленнее самих гребней: они рождаются сзади и гаснут впереди.
      vec2 wild = seaNoise((p - dir * pace * 0.5 / k) * k * 0.13 * mat2(0.8, 0.6, -0.6, 0.8) + n * 17.3);
      float high = 0.1 + 1.9 * wild.y * wild.y;
      float phase = dot(p, dir) * k - pace + n * 1.9 + (wild.x - 0.5) * 7.0;
      float peak = exp(sin(phase) - 1.0);
      float lean = peak * cos(phase) * high;
      seaSlope += dir * lean * weight * keep * amp;
      seaBroad += dir * lean * weight * keep * amp * mix(1.0, 0.12, smoothstep(1.0, 3.5, k));
      seaCrest += (peak - 0.47) * high * weight * keep;
      p -= dir * lean * 0.4 / k;
    }
    seaLost += amp * amp * weight * weight * 0.2 * (1.0 - keep * keep);
    total += weight;
    k *= 1.42;
    weight = min(1.0, weight * 1.3);
  }
  seaCrest /= total * 0.3;
}

vec4 under(vec2 uv) {
  ivec2 size = textureSize(tUnder, 0);
  return texelFetch(tUnder, clamp(ivec2(uv * vec2(size)), ivec2(0), size - 1), 0);
}

/** Близость к стенке между ячейками плавающих точек: 1 на самой стенке. Стенки и есть сетка каустики. */
float walls(vec2 p, float t) {
  vec2 cell = floor(p);
  float first = 4.0;
  float second = 4.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 at = cell + vec2(x, y);
    float d = length(at + 0.5 + 0.4 * sin(t + 6.2831853 * seaHash(at)) - p);
    if (d < first) { second = first; first = d; } else second = min(second, d);
  }
  return 1.0 - smoothstep(0.0, 0.3, second - first);
}

/** Сетка света на дне. В среднем около 0.3, на линиях до 1.6. */
float caustic(vec2 p, float t) {
  p += 0.2 * vec2(sin(p.y * 1.7 + t * 0.7), cos(p.x * 1.5 - t * 0.6));
  float a = walls(p, t);
  float b = walls(mat2(0.8, 0.6, -0.6, 0.8) * p * 0.63 + 7.3, -t * 0.8);
  return a * a * 0.8 + b * b * 0.35 + a * b * 0.45;
}

const int REACH_STEPS = 36;

/** Отражённый луч идёт по готовому кадру, пока не зайдёт за что-нибудь. rgb и уверенность. */
vec4 mirror(vec3 from, vec3 dir, vec3 sky) {
  float far = 420.0;
  if (from.z + dir.z * far > -0.2) far = (-0.2 - from.z) / dir.z;
  vec4 h0 = uProj * vec4(from, 1.0);
  vec4 h1 = uProj * vec4(from + dir * far, 1.0);
  float k0 = 1.0 / h0.w;
  float k1 = 1.0 / h1.w;
  vec2 s0 = h0.xy * k0;
  vec2 span = h1.xy * k1 - s0;
  // Луч обрывается у верха или низа кадра, поэтому все шаги приходятся на видимую часть.
  // За боковым краем продолжается крайний столбец: берег там почти всегда такой же.
  float end = abs(span.y) < 1e-5 ? 1.0 : min(1.0, (sign(span.y) - s0.y) / span.y);
  float before = 0.0;
  float last = h0.w;
  for (int i = 1; i <= REACH_STEPS; i++) {
    float t = end * pow(float(i) / float(REACH_STEPS), 1.6);
    float z = 1.0 / mix(k0, k1, t);
    float solid = under((s0 + span * t) * 0.5 + 0.5).a;
    if (z > solid && last < solid + 0.8 + solid * 0.05) {
      float hit = t;
      for (int j = 0; j < 5; j++) {
        float mid = (before + hit) * 0.5;
        if (1.0 / mix(k0, k1, mid) > under((s0 + span * mid) * 0.5 + 0.5).a) hit = mid; else before = mid;
      }
      vec2 at = s0 + span * hit;
      vec4 found = vec4(underColor(at * 0.5 + 0.5), under(at * 0.5 + 0.5).a);
      // Отражение дальней горы проходит сквозь ту же дымку, что и сама гора.
      vec3 color = mix(found.rgb, sky, 1.0 - exp(-found.a * uHaze * 0.7));
      return vec4(min(color, vec3(200.0)), 1.0 - smoothstep(0.86, 1.0, abs(at.y)));
    }
    before = t;
    last = z;
  }
  return vec4(0.0);
}
`;

const COMPOSE = /* glsl */ `
{
  float surface = vViewPosition.z;
  float dist = length(vViewPosition);
  vec3 toEye = (cameraPosition - vSea) / dist;
  vec2 at = gl_FragCoord.xy / vec2(textureSize(tUnder, 0));

  // Преломление: дно за рябью смещается, но то, что стоит перед водой, в неё не попадает.
  vec4 bed = under(at);
  vec2 push = (viewMatrix * vec4(-seaSlope.x, 0.0, -seaSlope.y, 0.0)).xy * uProj[1][1];
  // Вдали сдвиг меньше пикселя и давал бы только дрожь.
  vec2 bent = at + push * 0.9 * min(max(bed.a - surface, 0.0), 1.2) * (1.0 - smoothstep(0.1, 0.5, seaPixel)) / surface;
  if (under(bent).a > surface) bed = vec4(underColor(bent), under(bent).a);

  float through = max(bed.a - surface, 0.0) * dist / surface;
  float column = through * toEye.y;
  vec3 floorAt = vSea - toEye * through;
  vec3 seen = bed.rgb;

  // Сколько в общем свете прямого солнца: в тени, под тучами и ночью бликов на дне нет.
  const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
  float direct = dot(reflectedLight.directDiffuse, LUMA);
  float sunny = direct / max(direct + dot(reflectedLight.indirectDiffuse, LUMA), 1e-5);
  float net = uLook.z * sunny * smoothstep(0.03, 0.5, column) * exp(-column * (0.12 + uLook.x * 0.5)) * (1.0 - smoothstep(0.16, 0.55, seaPixel)) * (1.0 - seaIce);
  #if NUM_DIR_LIGHTS > 0
    if (net > 0.01) {
      vec3 sun = inverseTransformDirection(directLight.direction, viewMatrix);
      vec2 spot = floorAt.xz + sun.xz / max(sun.y, 0.35) * column;
      seen *= 1.0 + net * 1.7 * (caustic(spot * 0.95, uTime * 0.9) - 0.3);
    }
  #endif

  // Вода поглощает сначала красный, потом остальное: у берега видно дно, дальше оно тонет в цвете воды.
  vec3 tone = diffuse / max(max(diffuse.r, diffuse.g), max(diffuse.b, 1e-4));
  vec3 fade = exp(-uLook.x * (1.3 - tone) * (through + column * 0.7));
  // Рассеянный свет считается как у обычной поверхности, поэтому на закате вода теплеет, а ночью темнеет.
  vec3 body = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;
  body *= mix(2.3, 1.0, 1.0 - exp(-column * uLook.x * 1.4));
  // Гребень тоньше, и свет проходит сквозь него; впадина темнее.
  float glow = clamp(seaCrest * min(uLook.w, 1.5) * (1.0 - seaIce), -0.45, 1.0);
  body *= 1.0 + glow * 0.75;
  vec3 water = seen * fade + body * (1.0 - fade);

  // Отражение: чем острее угол, тем сильнее.
  vec3 up = normalize(vec3(-seaSlope.x, 1.0, -seaSlope.y));
  vec3 bounce = reflect(-toEye, up);
  bounce.y = max(bounce.y, 0.015);
  vec3 sky = vec3(0.0);
  #if defined(USE_ENVMAP) && defined(ENVMAP_TYPE_PMREM)
    sky = textureLod(envMap, envMapRotation * bounce, roughnessToMip(max(roughnessFactor, 0.12))).rgb * envMapIntensity;
  #endif
  vec3 calm = reflect(-toEye, normalize(vec3(-seaBroad.x, 1.0, -seaBroad.y)));
  calm.y = max(calm.y, 0.015);
  vec4 image = mirror(-vViewPosition, normalize((viewMatrix * vec4(calm, 0.0)).xyz), sky);
  float facing = clamp(dot(toEye, up), 0.0, 1.0);
  float share = clamp((0.05 + 0.95 * pow(1.0 - facing, 3.6)) * uLook.y, 0.0, 0.96) * smoothstep(0.0, 0.14, column);
  water = mix(water, mix(sky, image.rgb, image.a), share);
  water += reflectedLight.directSpecular * min(uLook.y, 1.0) * smoothstep(0.0, 0.14, column);

  if (uSurf.y > 0.0) {
    // Кружево у самой кромки: вода набегает на песок и оставляет белый край. Так же пенятся камни и коряги.
    float lap = 0.16 + 0.12 * sin(uTime * 0.85 + vSea.x * 0.3) * cos(vSea.z * 0.27);
    float rim = (1.0 - smoothstep(lap * 0.4, lap * 1.8, column)) * smoothstep(1.4, 0.2, seaPixel);
    float amount = clamp(max(seaFoam, rim * 0.85 * min(1.0, uSurf.y * 1.6)), 0.0, 1.0) * (1.0 - seaIce);
    if (amount > 0.01) {
      vec2 q = vSea.xz * 1.15 + vec2(uTime * 0.12, -uTime * 0.09);
      vec2 torn = seaNoise(q * 0.9 - uTime * 0.05);
      q += (torn - 0.5) * 1.1;
      // Нити рвутся по шуму, иначе редкая пена похожа на пчелиные соты.
      float lace = max(walls(q, uTime * 0.5), walls(q * 2.3 + 3.1, -uTime * 0.4) * 0.8) * (0.35 + 0.65 * smoothstep(0.3, 0.65, seaNoise(q * 1.6 + 9.0).x));
      // Там, где пена гуще, дыры в кружеве затягиваются. Вдали кружево мельче пикселя, остаётся ровная белизна.
      float solid = smoothstep(1.0 - amount, 1.35 - amount, 0.25 + lace * 0.75);
      float cover = mix(solid, amount * 0.75, smoothstep(0.22, 0.85, seaPixel));
      vec3 lit = (reflectedLight.directDiffuse + reflectedLight.indirectDiffuse) / max(diffuseColor.rgb, vec3(0.004));
      water = mix(water, lit * vec3(0.78, 0.82, 0.84), cover * 0.94);
    }
  }

  outgoingLight = mix(water, outgoingLight + image.rgb * image.a * share * 0.25, seaIce);
}
#include <opaque_fragment>`;

export class Water {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  readonly surf = new Surf();
  private readonly look = { value: new THREE.Vector4(0.5, 1, 1, 1) };
  private readonly fine = waterGeometry(192);
  /** Без прибоя вода плоская, и густая сетка ей ни к чему: рябь рисует шейдер. */
  private readonly flat = waterGeometry(8);

  constructor() {
    this.mesh = new THREE.Mesh(this.fine, this.material());
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.layers.set(WATER_LAYER);
  }

  set(color: string, look: WaterLook): void {
    this.mesh.material.color.set(color);
    // Шаг ползунка меняет видимость на глаз равномерно: от полуметра в болоте до десятка метров у острова.
    this.surf.set(look.surf, windUniforms.uWind.value.z);
    this.mesh.geometry = this.surf.uniforms.uSurf.value.y > 0 ? this.fine : this.flat;
    this.look.value.set(2.6 * 0.035 ** look.clarity, look.reflect, look.caustics, look.waves);
  }

  /** Сгущение сетки едет за камерой метровыми шагами, иначе вершины плыли бы по волнам. */
  follow(eye: THREE.Vector3): void {
    this.mesh.position.x = Math.round(eye.x);
    this.mesh.position.z = Math.round(eye.z);
  }

  chart(land: Seabed): void {
    this.surf.chart(land);
  }

  /** Насколько волна приподняла воду в точке. */
  lift(x: number, z: number): number {
    const { uTime, uWind } = windUniforms;
    return this.surf.heightAt(x, z, uTime.value, uWind.value.x, uWind.value.y) * (1 - smoothstep(0.45, 0.95, climateUniforms.uSeason.value.w));
  }

  private material(): THREE.MeshStandardMaterial {
    // Вода сама смешивает себя с дном, поэтому для видеокарты она непрозрачна.
    const m = new THREE.MeshStandardMaterial({ color: '#1f4a4e', roughness: 0.09, metalness: 0 });
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, waterUniforms, this.surf.uniforms, { uTime: windUniforms.uTime, uWind: windUniforms.uWind, uSeason: climateUniforms.uSeason, uWet: climateUniforms.uWet, uLook: this.look });
      s.vertexShader = s.vertexShader
        .replace('#include <common>', `#include <common>\nvarying vec3 vSea;\nuniform float uTime;\nuniform vec4 uWind;\nuniform vec4 uSeason;\n${SURF_PARS}`)
        .replace('#include <begin_vertex>', /* glsl */ `#include <begin_vertex>
          vSea = (modelMatrix * vec4(position, 1.0)).xyz;
          if (uSurf.y > 0.0) {
            // Вдали сетка реже волны, там остаётся только её рисунок.
            float calm = (1.0 - smoothstep(70.0, 170.0, distance(vSea.xz, cameraPosition.xz))) * (1.0 - smoothstep(0.45, 0.95, uSeason.w));
            float swell = calm > 0.0 ? surf(vSea.xz).x * calm : 0.0;
            transformed.y += swell;
            vSea.y += swell;
          }`);
      s.fragmentShader = s.fragmentShader
        .replace('#include <lights_physical_pars_fragment>', `#include <lights_physical_pars_fragment>\n${PARS}`)
        .replace('#include <roughnessmap_fragment>', /* glsl */ `#include <roughnessmap_fragment>
          // Зимой вода замерзает: светлее, матовее и без волн.
          seaIce = smoothstep(0.45, 0.95, uSeason.w);
          if (seaIce > 0.0) {
            // Лёд: тёмный прозрачный под сдутым снегом, с пятнами инея и редкими трещинами.
            float frost = seaNoise(vSea.xz * 0.14).x * 0.55 + seaNoise(vSea.xz * 0.6 + 4.0).x * 0.3 + seaNoise(vSea.xz * 2.3).x * 0.15;
            float crack = smoothstep(0.72, 0.96, walls(vSea.xz * 0.17 + (seaNoise(vSea.xz * 0.5) - 0.5) * 0.5, 0.0)) * exp(-length(vViewPosition) * 0.02);
            vec3 pane = mix(vec3(0.14, 0.27, 0.35), vec3(0.5, 0.6, 0.67), smoothstep(0.34, 0.66, frost));
            diffuseColor.rgb = mix(diffuseColor.rgb, mix(pane, vec3(0.62, 0.72, 0.78), crack * 0.8), seaIce);
          }
          {
            // Картинка собирается из крупных пикселей, поэтому след одной выборки берётся с запасом.
            vec2 px = dFdx(vSea.xz) * 2.0;
            vec2 py = dFdy(vSea.xz) * 2.0;
            seaPixel = max(length(px), length(py));
            float amp = (0.018 + 0.05 * min(uWind.z, 2.5)) * uLook.w * (1.0 - seaIce);
            ripples(amp * 1.7, px, py);
            if (uSurf.y > 0.0) {
              vec3 here = surf(vSea.xz);
              float gap = max(0.4, seaPixel * 0.5);
              vec2 rise = vec2(surf(vSea.xz + vec2(gap, 0.0)).x, surf(vSea.xz + vec2(0.0, gap)).x) - here.x;
              rise *= (1.0 - smoothstep(1.5, 7.0, seaPixel)) * (1.0 - seaIce) / gap;
              seaSlope += rise;
              seaBroad += rise;
              seaFoam = here.y * (1.0 - smoothstep(2.0, 9.0, seaPixel) * 0.6);
            }
            // Рябь от капель.
            float drop = 1.0 - smoothstep(0.35, 1.3, seaPixel * 9.0);
            seaSlope += amp * uWet * 1.6 * drop * vec2(cos(vSea.x * 9.0 + sin(vSea.z * 7.0 + uTime * 9.0) * 2.0), cos(vSea.z * 9.5 + sin(vSea.x * 8.0 - uTime * 8.0) * 2.0));
            roughnessFactor = sqrt(roughnessFactor * roughnessFactor + min(0.12, seaLost * 2.0));
          }
          roughnessFactor = mix(roughnessFactor, 0.34, seaIce);`)
        .replace('#include <normal_fragment_begin>', /* glsl */ `
          vec3 normal = normalize((viewMatrix * vec4(normalize(vec3(-seaSlope.x, 1.0, -seaSlope.y)), 0.0)).xyz);
          vec3 nonPerturbedNormal = normal;`)
        .replace('#include <opaque_fragment>', COMPOSE);
    };
    m.customProgramCacheKey = () => 'water';
    return m;
  }
}
