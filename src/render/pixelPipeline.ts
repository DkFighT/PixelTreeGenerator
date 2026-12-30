import * as THREE from 'three';
import { HORIZON_N } from './environment';
import { PALETTES } from './palettes';
import { GLOW_PARS, GLOW_VERTEX, SkyGlow } from './skyGlow';
import { WATER_LAYER, waterUniforms } from './water';

export interface PixelSettings {
  size: number;
  smooth: number;
  outline: number;
  levels: number;
  dither: number;
  palette: string;
  saturation: number;
  contrast: number;
}

export interface FogSettings { horizon: Float32Array | null; turn: number }

const MAX_COLORS = 32;

const OKLAB = /* glsl */ `
vec3 toOklab(vec3 c) {
  float l = pow(max(dot(c, vec3(0.4122214708, 0.5363325363, 0.0514459929)), 0.0), 1.0 / 3.0);
  float m = pow(max(dot(c, vec3(0.2119034982, 0.6806995451, 0.1073969566)), 0.0), 1.0 / 3.0);
  float s = pow(max(dot(c, vec3(0.0883024619, 0.2817188376, 0.6299787005)), 0.0), 1.0 / 3.0);
  return vec3(
    dot(vec3(l, m, s), vec3(0.2104542553, 0.7936177850, -0.0040720468)),
    dot(vec3(l, m, s), vec3(1.9779984951, -2.4285922050, 0.4505937099)),
    dot(vec3(l, m, s), vec3(0.0259040371, 0.7827717662, -0.8086757660)));
}
vec3 fromOklab(vec3 c) {
  float l = c.x + 0.3963377774 * c.y + 0.2158037573 * c.z;
  float m = c.x - 0.1055613458 * c.y - 0.0638541728 * c.z;
  float s = c.x - 0.0894841775 * c.y - 1.2914855480 * c.z;
  l = l * l * l; m = m * m * m; s = s * s * s;
  return vec3(
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s);
}
vec3 toSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}`;

const PIXEL_FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D tColor;
uniform highp sampler2D tDepth;
uniform int uSS;
uniform vec2 uLow;
uniform vec2 uClip;
uniform float uExposure;
uniform float uOutline;
uniform float uLevels;
uniform float uDither;
uniform float uSaturation;
uniform float uContrast;
uniform float uFog;
uniform vec2 uFocus;
uniform sampler2D tHorizon;
uniform float uTurn;
uniform mat4 uInvProj;
uniform mat4 uCamWorld;
uniform bool uCutout;
uniform int uPaletteSize;
uniform vec3 uPalette[${MAX_COLORS}];
out vec4 outColor;
${OKLAB}
${GLOW_PARS}

const float HAZE_TOP = 150.0;

float viewDepth(float d) {
  float z = d * 2.0 - 1.0;
  return 2.0 * uClip.x * uClip.y / (uClip.y + uClip.x - z * (uClip.y - uClip.x));
}

// Аппроксимация ACES (Stephen Hill): мягкие света и насыщенные тени.
vec3 filmic(vec3 c) {
  const mat3 A = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
  const mat3 B = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
  c = A * c;
  c = (c * (c + 0.0245786) - 0.000090537) / (c * (0.983729 * c + 0.4329510) + 0.238081);
  return clamp(B * c, 0.0, 1.0);
}

float bayer(ivec2 p) {
  const float m[16] = float[16](0., 8., 2., 10., 12., 4., 14., 6., 3., 11., 1., 9., 15., 7., 13., 5.);
  return (m[(p.y & 3) * 4 + (p.x & 3)] + 0.5) / 16.0;
}

float centreDepth(ivec2 low) {
  low = clamp(low, ivec2(0), ivec2(uLow) - 1);
  return viewDepth(texelFetch(tDepth, low * uSS + uSS / 2, 0).r);
}

void main() {
  ivec2 low = ivec2(gl_FragCoord.xy);
  vec3 sum = vec3(0.0);
  float near = 1e9;
  float covered = 0.0;
  float total = float(uSS * uSS);

  vec2 ndc = gl_FragCoord.xy / uLow * 2.0 - 1.0;
  vec4 v = uInvProj * vec4(ndc, 1.0, 1.0);
  vec3 ray = normalize(mat3(uCamWorld) * (v.xyz / v.w));
  // Дымка берёт цвет неба у горизонта в той же стороне, поэтому даль сливается с небом без шва.
  vec3 haze = texture(tHorizon, vec2((atan(ray.z, ray.x) + uTurn) / 6.2831853 + 0.5, 0.5)).rgb;

  vec3 forward = -uCamWorld[2].xyz;
  vec3 shafts = uGlowSet.x > 0.0 ? uGlow * uGlowSet.x * 1.5 * textureLod(tRays, gl_FragCoord.xy / uLow, 0.0).r : vec3(0.0);
  vec3 lens = glare(gl_FragCoord.xy, ray);
  vec3 stars = uGlowSet.z > 0.0 && ray.y > 0.0 ? starlight(low, ray) * uGlowSet.z * smoothstep(0.0, 0.22, ray.y) : vec3(0.0);
  // Снимок неба у самого солнца пересвечен до белого: возвращаем ему цвет.
  float near0 = uSun.z * uGlowSet.y * exp(-acos(clamp(dot(ray, uSunDir), -1.0, 1.0)) * 3.0);
  vec3 warm = mix(vec3(1.0), uGlow / max(max(uGlow.r, max(uGlow.g, uGlow.b)), 1e-6), min(near0, 1.0) * 0.8);
  float ground = exp(-clamp(uCamWorld[3].y, -60.0, 600.0) / HAZE_TOP);

  for (int y = 0; y < uSS; y++) {
    for (int x = 0; x < uSS; x++) {
      ivec2 at = low * uSS + ivec2(x, y);
      float raw = texelFetch(tDepth, at, 0).r;
      float d = viewDepth(raw);
      vec3 c = min(texelFetch(tColor, at, 0).rgb, vec3(2000.0));
      bool solid = raw < 0.9999999;
      if (uCutout) {
        if (!solid) continue;
        // Подземная часть ствола и корней на спрайте не нужна.
        vec2 spot = (vec2(at) + 0.5) / (uLow * float(uSS)) * 2.0 - 1.0;
        vec4 q = uInvProj * vec4(spot, raw * 2.0 - 1.0, 1.0);
        if ((uCamWorld * vec4(q.xyz / q.w, 1.0)).y < -0.02) continue;
      }
      if (solid) {
        near = min(near, d);
        // Дымка густая в низинах и редеет с высотой, поэтому вершины поднимаются над ней.
        float climb = clamp(ray.y * d / dot(ray, forward) / HAZE_TOP, -6.0, 12.0);
        float air = abs(climb) < 1e-3 ? 1.0 : (1.0 - exp(-climb)) / climb;
        c = mix(c, haze, 1.0 - exp(-d * uFog * air * ground));
        // Всё, что стоит за главным деревом, чуть светлее и бледнее, чтобы крона не терялась на фоне леса.
        c = mix(c, haze * 0.8, uFocus.y * smoothstep(uFocus.x, uFocus.x * 1.5 + 12.0, d));
      }
      else {
        // Облака и сияние луны закрывают звёзды.
        c += stars / uExposure * (1.0 - smoothstep(0.35, 1.3, dot(c, vec3(0.2126, 0.7152, 0.0722)) * uExposure));
        c *= warm;
        c = mix(c, haze, exp(-max(ray.y, 0.0) * 22.0) * smoothstep(0.0, 0.0008, uFog));
      }
      // Чем дальше предмет, тем больше светящегося воздуха перед ним.
      c += shafts * (solid ? 1.0 - 0.6 * exp(-d * 0.04) : 0.3) + lens;
      sum += filmic(c * uExposure);
      covered += 1.0;
    }
  }
  if (uCutout && covered < total * 0.5) { outColor = vec4(0.0); return; }
  vec3 color = sum / max(covered, 1.0);

  if (uOutline > 0.0 && near < 1e8) {
    // Обратная глубина вдоль любой плоскости меняется равномерно, поэтому вода и поле под острым углом перепада не дают.
    float mid = centreDepth(low);
    vec2 bend = 2.0 / mid - vec2(1.0 / centreDepth(low + ivec2(1, 0)) + 1.0 / centreDepth(low - ivec2(1, 0)),
                                 1.0 / centreDepth(low + ivec2(0, 1)) + 1.0 / centreDepth(low - ivec2(0, 1)));
    float gap = max(bend.x, bend.y) * mid * mid;
    float limit = 0.35 + near * 0.022;
    float edge = smoothstep(limit, limit * 3.0, gap) * exp(-near * (0.002 + uFog));
    color *= 1.0 - edge * uOutline * 0.75;
  }

  vec3 lab = toOklab(color);
  lab.x = clamp(mix(0.52, lab.x, uContrast), 0.0, 1.0);
  lab.yz *= uSaturation;
  float grain = bayer(low) - 0.5;

  if (uPaletteSize > 0) {
    vec3 probe = lab;
    probe.x += grain * uDither * 0.11;
    float best = 1e9;
    vec3 pick = vec3(0.0);
    for (int i = 0; i < uPaletteSize; i++) {
      vec3 e = probe - uPalette[i];
      e.yz *= 1.5;
      float q = dot(e, e);
      if (q < best) { best = q; pick = uPalette[i]; }
    }
    lab = pick;
  } else if (uLevels > 0.0) {
    lab.x = floor(lab.x * uLevels + 0.5 + grain * uDither) / uLevels;
    float tone = uLevels * 3.2;
    lab.yz = floor(lab.yz * tone + 0.5 + grain * uDither * 0.6) / tone;
  }
  outColor = vec4(toSrgb(fromOklab(lab)), 1.0);
}`;

/** Копия кадра без воды: цвет и расстояние вдоль взгляда. Из буфера, в который рисуешь, читать нельзя. */
const UNDER_FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D tColor;
uniform highp sampler2D tDepth;
uniform vec2 uClip;
out vec4 outColor;
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  float z = texelFetch(tDepth, at, 0).r * 2.0 - 1.0;
  outColor = vec4(min(texelFetch(tColor, at, 0).rgb, vec3(2000.0)), 2.0 * uClip.x * uClip.y / (uClip.y + uClip.x - z * (uClip.y - uClip.x)));
}`;

const UPSCALE_FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D tLow;
uniform float uSize;
out vec4 outColor;
void main() {
  ivec2 at = min(ivec2(gl_FragCoord.xy / uSize), textureSize(tLow, 0) - 1);
  outColor = vec4(texelFetch(tLow, at, 0).rgb, 1.0);
}`;

const FULLSCREEN = /* glsl */ `void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`;

function srgbHexToOklab(hex: string): THREE.Vector3 {
  const c = new THREE.Color(hex); // уже в линейном пространстве
  const l = Math.cbrt(0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b);
  const m = Math.cbrt(0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b);
  const s = Math.cbrt(0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b);
  return new THREE.Vector3(
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  );
}

/** Рендер в малое разрешение, затем контуры, дизеринг, палитра и увеличение без сглаживания. */
export class PixelPipeline {
  private readonly hi: THREE.WebGLRenderTarget;
  private readonly low: THREE.WebGLRenderTarget;
  private readonly under: THREE.WebGLRenderTarget;
  private readonly copy: THREE.ShaderMaterial;
  /** Есть ли в сцене вода. Без неё второй проход не нужен. */
  wet = false;
  private readonly quad: THREE.Mesh;
  private readonly flat = new THREE.Scene();
  private readonly flatCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly pixel: THREE.ShaderMaterial;
  private readonly upscale: THREE.ShaderMaterial;
  private readonly horizon = new THREE.DataTexture(new Uint16Array(HORIZON_N * 4), HORIZON_N, 1, THREE.RGBAFormat, THREE.HalfFloatType);
  exposure = 1;
  readonly glow: SkyGlow;
  lowWidth = 1;
  lowHeight = 1;

  constructor(private readonly renderer: THREE.WebGLRenderer) {
    this.hi = new THREE.WebGLRenderTarget(4, 4, {
      type: THREE.HalfFloatType,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthTexture: new THREE.DepthTexture(4, 4, THREE.FloatType),
    });
    this.low = new THREE.WebGLRenderTarget(4, 4, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: false,
    });
    this.under = new THREE.WebGLRenderTarget(4, 4, {
      type: renderer.extensions.has('EXT_color_buffer_float') ? THREE.FloatType : THREE.HalfFloatType,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: false,
    });
    waterUniforms.tUnder.value = this.under.texture;
    this.horizon.wrapS = THREE.RepeatWrapping;
    this.horizon.minFilter = this.horizon.magFilter = THREE.LinearFilter;
    this.horizon.needsUpdate = true;
    const u = (value: unknown) => ({ value });
    this.pixel = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: GLOW_VERTEX, fragmentShader: PIXEL_FRAGMENT, depthTest: false, depthWrite: false,
      uniforms: {
        tColor: u(this.hi.texture), tDepth: u(this.hi.depthTexture), uSS: u(2), uLow: u(new THREE.Vector2()),
        uClip: u(new THREE.Vector2()), uExposure: u(1), uOutline: u(0), uLevels: u(0), uDither: u(0),
        uSaturation: u(1), uContrast: u(1), uFog: u(0), uFocus: u(new THREE.Vector2(0, 0)), tHorizon: u(this.horizon), uTurn: u(0),
        uInvProj: u(new THREE.Matrix4()), uCamWorld: u(new THREE.Matrix4()),
        uCutout: u(false), uPaletteSize: u(0),
        uPalette: u(Array.from({ length: MAX_COLORS }, () => new THREE.Vector3())),
      },
    });
    this.glow = new SkyGlow(FULLSCREEN, this.hi.depthTexture!, this.pixel.uniforms as never);
    Object.assign(this.pixel.uniforms, this.glow.uniforms);
    this.copy = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: FULLSCREEN, fragmentShader: UNDER_FRAGMENT, depthTest: false, depthWrite: false,
      uniforms: { tColor: u(this.hi.texture), tDepth: u(this.hi.depthTexture), uClip: this.pixel.uniforms.uClip },
    });
    this.upscale = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: FULLSCREEN, fragmentShader: UPSCALE_FRAGMENT, depthTest: false, depthWrite: false,
      uniforms: { tLow: u(this.low.texture), uSize: u(4) },
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.pixel);
    this.quad.frustumCulled = false;
    this.flat.add(this.quad);
  }

  /** Отделяет передний план от фона: с какого расстояния и насколько сильно. */
  setFocus(from: number, strength: number): void {
    this.pixel.uniforms.uFocus.value.set(from, strength);
  }

  setFog(density: number): void {
    this.pixel.uniforms.uFog.value = density;
    waterUniforms.uHaze.value = density;
  }

  apply(s: PixelSettings, fog: FogSettings): void {
    const u = this.pixel.uniforms;
    u.uSS.value = Math.round(s.smooth);
    u.uOutline.value = s.outline;
    u.uLevels.value = Math.round(s.levels);
    u.uDither.value = s.dither;
    u.uSaturation.value = s.saturation;
    u.uContrast.value = s.contrast;
    u.uTurn.value = fog.turn;
    if (fog.horizon) {
      const data = this.horizon.image.data as unknown as Uint16Array;
      fog.horizon.forEach((v, i) => (data[i] = THREE.DataUtils.toHalfFloat(Math.min(v, 65000))));
      this.horizon.needsUpdate = true;
    }
    const colors = (PALETTES.find((p) => p.id === s.palette) ?? PALETTES[0]).colors;
    u.uPaletteSize.value = colors.length;
    colors.forEach((c, i) => u.uPalette.value[i].copy(srgbHexToOklab(c)));
  }

  private pass(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null): void {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.flat, this.flatCam);
  }

  private renderLow(scene: THREE.Scene, camera: THREE.PerspectiveCamera, w: number, h: number, cutout: boolean): void {
    const u = this.pixel.uniforms;
    const ss = u.uSS.value as number;
    this.lowWidth = w;
    this.lowHeight = h;
    if (this.hi.width !== w * ss || this.hi.height !== h * ss) this.hi.setSize(w * ss, h * ss);
    if (this.low.width !== w || this.low.height !== h) this.low.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    u.uLow.value.set(w, h);
    u.uClip.value.set(camera.near, camera.far);
    u.uExposure.value = this.exposure;
    u.uInvProj.value.copy(camera.projectionMatrixInverse);
    u.uCamWorld.value.copy(camera.matrixWorld);
    u.uCutout.value = cutout;
    if (cutout || !this.wet) {
      // Дождь живёт в слое воды и рисуется вместе со всеми.
      if (!cutout) camera.layers.enable(WATER_LAYER);
      this.renderer.setRenderTarget(this.hi);
      this.renderer.render(scene, camera);
    } else this.renderWet(scene, camera);
    this.glow.render((m, t) => this.pass(m, t), camera, w, h, !cutout);
    this.pass(this.pixel, this.low);
  }

  /** Сначала всё, кроме воды, потом вода: она отражает и преломляет уже готовый кадр. */
  private renderWet(scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    const { renderer, hi, under } = this;
    if (under.width !== hi.width || under.height !== hi.height) under.setSize(hi.width, hi.height);
    waterUniforms.uProj.value.copy(camera.projectionMatrix);
    camera.layers.set(0);
    renderer.setRenderTarget(hi);
    renderer.render(scene, camera);
    this.pass(this.copy, under);
    const { background } = scene;
    camera.layers.set(WATER_LAYER);
    renderer.autoClear = false;
    // Небо и матрицы уже готовы после первого прохода.
    scene.background = null;
    scene.matrixWorldAutoUpdate = false;
    try {
      renderer.setRenderTarget(hi);
      renderer.render(scene, camera);
    } finally {
      renderer.autoClear = true;
      scene.background = background;
      scene.matrixWorldAutoUpdate = true;
      camera.layers.enable(0);
    }
  }

  /** size: сколько физических пикселей экрана занимает один пиксель картинки. */
  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera, width: number, height: number, size: number): void {
    this.renderLow(scene, camera, Math.max(8, Math.ceil(width / size)), Math.max(8, Math.ceil(height / size)), false);
    this.upscale.uniforms.uSize.value = size;
    this.pass(this.upscale, null);
  }

  /** Спрайт с прозрачным фоном: каждый пиксель картинки равен пикселю PNG. */
  sprite(scene: THREE.Scene, camera: THREE.PerspectiveCamera, w: number, h: number): HTMLCanvasElement {
    // Спрайт рисуется другой камерой, поэтому карта теней нужна своя, а следующему кадру снова нужна прежняя.
    this.renderer.shadowMap.needsUpdate = true;
    this.renderLow(scene, camera, w, h, true);
    this.renderer.shadowMap.needsUpdate = true;
    const px = new Uint8Array(w * h * 4);
    this.renderer.readRenderTargetPixels(this.low, 0, 0, w, h, px);
    this.renderer.setRenderTarget(null);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    const img = ctx.createImageData(w, h);
    for (let y = 0; y < h; y++) img.data.set(px.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
    ctx.putImageData(img, 0, 0);
    return canvas;
  }
}
