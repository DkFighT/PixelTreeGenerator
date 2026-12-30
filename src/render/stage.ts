import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { applyClimateUniforms, blendClimate, computeClimate, type Climate, type SeasonSettings, type WeatherSettings } from './climate';
import { loadSky, SKIES, type SkyData } from './environment';
import { View } from './culling';
import { WATER_LAYER } from './water';
import { LeafFall, type LeafSource } from './leafFall';
import { Lightning, Precipitation } from './precipitation';
import { PixelPipeline, type PixelSettings } from './pixelPipeline';
import { Pace } from './pace';
import type { GlowSettings } from './skyGlow';
import { applyWind, windUniforms, type WindSettings } from './wind';

export interface LightSettings {
  sky: string;
  rotation: number;
  exposure: number;
  sun: number;
  ambient: number;
  shadow: number;
  fog: number;
}

export interface SceneSettings { season: SeasonSettings; weather: WeatherSettings; wind: WindSettings; light: LightSettings; glow: GlowSettings; pixel: PixelSettings; detail: DetailSettings }
/** distance: во сколько раз дальше обычного держатся подробные модели. */
export interface DetailSettings { distance: number }

export const DEFAULT_SCENE: SceneSettings = {
  season: { month: 6.5, leafFall: 1 },
  weather: { type: 'clear', power: 1 },
  wind: { strength: 0.45, direction: 20, speed: 1, gusts: 0.5, turbulence: 0.5 },
  light: { sky: 'golden', rotation: 0, exposure: 1, sun: 1, ambient: 1, shadow: 1, fog: 0.25 },
  glow: { rays: 1, flare: 1, stars: 1 },
  detail: { distance: 1 },
  pixel: { size: 4, smooth: 2, outline: 0.5, levels: 22, dither: 0.5, palette: 'none', saturation: 1.12, contrast: 1.08 },
};

const UP = new THREE.Vector3(0, 1, 0);

/** Общая для обоих режимов часть: рендерер, HDRI-свет, солнце с тенями, камера. */
export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(32, 1, 0.4, 7000);
  readonly controls: OrbitControls;
  readonly pipeline: PixelPipeline;
  readonly sun = new THREE.DirectionalLight(0xffffff, 3);
  readonly sunDir = new THREE.Vector3(0.4, 0.7, 0.3).normalize();
  private sky: SkyData | null = null;
  private skyId = '';
  private readonly cache = new Map<string, Promise<SkyData>>();
  private chosen = '';
  /** Небо, которое сейчас на экране: пока грузится новое, отличается от skyId. */
  private shown = '';
  private climate: Climate;
  private target: Climate;
  /** Что сейчас видит камера: по нему отсекается всё, что за кадром. */
  readonly view = new View();
  /** Откуда и куда смотрела камера, когда карта теней рисовалась в последний раз. */
  private readonly shadowEye = new THREE.Vector3(1e9, 0, 0);
  private readonly shadowDir = new THREE.Vector3();
  readonly leafFall = new LeafFall();
  private readonly rain = new Precipitation();
  readonly lightning = new Lightning();
  private exposure = 1;
  /** Где на небе видно солнце или луну. */
  readonly glowDir = new THREE.Vector3(0, 1, 0);
  settings: SceneSettings;

  constructor(readonly canvas: HTMLCanvasElement, settings: SceneSettings) {
    this.settings = settings;
    this.climate = this.target = computeClimate(settings.season, settings.weather);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.pipeline = new PixelPipeline(this.renderer);
    this.sun.castShadow = true;
    // Свет действует только на слои, в которых состоит сам.
    this.sun.layers.enable(WATER_LAYER);
    this.rain.mesh.layers.set(WATER_LAYER);
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.scene.matrixAutoUpdate = false;
    this.scene.add(this.sun, this.sun.target, this.leafFall.mesh, this.rain.mesh, this.lightning.bolt);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.53;
  }

  /** Название видеокарты, если браузер его не скрывает. */
  get gpu(): string {
    const gl = this.renderer.getContext();
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  }

  /** Своя карта неба, загруженная пользователем. */
  registerSky(id: string, url: string): Promise<SkyData> {
    const p = loadSky(url);
    this.cache.set(id, p);
    return p;
  }

  /** id: небо, выбранное человеком. В непогоду вместо него показывается облачное. */
  async useSky(chosen: string): Promise<void> {
    this.chosen = chosen;
    const id = computeClimate(this.settings.season, this.settings.weather).cloud > 0 ? 'overcast' : chosen;
    if (id === this.skyId && this.sky) return this.apply();
    this.skyId = id;
    // Погода начинается сразу, небо догонит её после загрузки.
    this.apply();
    let p = this.cache.get(id);
    if (!p) {
      p = loadSky(`${import.meta.env.BASE_URL}hdri/${id}.hdr`);
      this.cache.set(id, p);
      p.catch(() => this.cache.delete(id));
    }
    const sky = await p;
    if (this.skyId !== id) return;
    this.sky = sky;
    this.shown = id;
    this.scene.environment = sky.ambient;
    this.scene.background = sky.background;
    this.apply();
  }

  apply(): void {
    const { light, pixel, season, weather } = this.settings;
    this.target = computeClimate(season, weather);
    const sky = this.sky;
    const turn = (light.rotation * Math.PI) / 180;
    if (sky) {
      this.scene.environmentRotation.set(0, turn, 0);
      this.scene.backgroundRotation.set(0, turn, 0);
      this.sunDir.copy(sky.sunDirection).applyAxisAngle(UP, turn);
      this.glowDir.copy(sky.diskDirection).applyAxisAngle(UP, turn);
      this.sun.color.copy(sky.sunColor);
      const info = SKIES.find((s) => s.id === this.chosen);
      if (info) this.sun.color.multiply(new THREE.Color(info.tint));
      // Под облаками сохраняется время суток выбранного неба: ночь остаётся ночью.
      const veil = this.shown === this.chosen ? 1 : SKIES.find((s) => s.id === this.shown)?.gain ?? 1;
      this.exposure = sky.exposure * (info?.gain ?? 1) * veil * light.exposure;
    }
    this.sun.shadow.intensity = light.shadow;
    this.pipeline.apply(pixel, { horizon: sky?.horizon ?? null, turn });
    this.applyClimate();
  }

  /** Мгновенно приводит сцену к выбранным сезону и погоде, без плавного перехода. */
  settle(): void {
    this.climate = this.target;
    this.applyClimate();
  }

  private applyClimate(): void {
    const c = this.climate;
    const { light, wind } = this.settings;
    applyClimateUniforms(c);
    applyWind(wind, c.gale);
    const flash = 1 + this.lightning.flash * 2.2;
    this.sun.intensity = (this.sky?.sunIntensity ?? 1) * light.sun;
    this.scene.environmentIntensity = light.ambient * flash;
    this.scene.backgroundIntensity = flash;
    this.pipeline.exposure = this.exposure * (1 - 0.22 * Math.min(1, c.rain) - 0.2 * Math.min(1, c.thunder));
    const gain = SKIES.find((s) => s.id === this.chosen)?.gain ?? 1;
    const night = this.chosen === 'night' ? 1 - Math.min(1, c.cloud) : 0;
    this.pipeline.glow.settings = this.settings.glow;
    this.pipeline.glow.source = {
      dir: this.glowDir, color: this.sun.color, night, turn: (light.rotation * Math.PI) / 180, exposure: this.pipeline.exposure, haze: light.fog,
      // За сплошными тучами светила не видно. На пасмурной карте его нет вовсе.
      power: this.chosen === 'overcast' ? 0 : (1 - Math.min(1, c.cloud)) * Math.min(1.5, light.sun) * gain ** 0.6,
    };
    this.pipeline.setFog(light.fog * 0.0036 + c.haze * 0.0065);
  }

  /** Насколько небо затянуто: без солнца нет и теней от облаков. */
  get overcast(): number {
    return this.climate.cloud;
  }

  /** Вектор ветра с учётом погоды: направление и сила. */
  private get breeze(): THREE.Vector2 {
    const w = windUniforms.uWind.value;
    return new THREE.Vector2(w.x, w.y).multiplyScalar(w.z);
  }

  /** Наводит карту теней на область. Шаг в один тексель убирает дрожание краёв при движении камеры. */
  fitShadow(center: THREE.Vector3, extent: number): void {
    const cam = this.sun.shadow.camera;
    if (cam.right !== extent) {
      cam.left = cam.bottom = -extent;
      cam.right = cam.top = extent;
      cam.near = 1;
      cam.far = extent * 5;
      cam.updateProjectionMatrix();
      this.sun.shadow.normalBias = (extent / 1024) * 1.6;
    }
    const texel = (extent * 2) / this.sun.shadow.mapSize.x;
    const right = new THREE.Vector3().crossVectors(UP, this.sunDir).normalize();
    const up = new THREE.Vector3().crossVectors(this.sunDir, right);
    const snap = (v: THREE.Vector3) => Math.round(center.dot(v) / texel) * texel;
    const c = right.clone().multiplyScalar(snap(right)).addScaledVector(up, snap(up)).addScaledVector(this.sunDir, center.dot(this.sunDir));
    this.sun.target.position.copy(c);
    this.sun.position.copy(c).addScaledVector(this.sunDir, extent * 2.5);
    this.sun.updateMatrixWorld();
    this.sun.target.updateMatrixWorld();
  }

  resize(): void {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) this.renderer.setSize(w, h, false);
    // Пропорции нужны ещё до рендера: по ним решается, что попадает в кадр.
    const aspect = Math.max(8, Math.ceil(w / this.pixelSize)) / this.rows;
    if (this.camera.aspect !== aspect) {
      this.camera.aspect = aspect;
      this.camera.updateProjectionMatrix();
    }
  }

  get pixelSize(): number {
    return Math.max(1, Math.round(this.settings.pixel.size * (window.devicePixelRatio || 1)));
  }

  /** Высота картинки в крупных пикселях. */
  get rows(): number {
    return Math.max(8, Math.ceil(this.canvas.height / this.pixelSize));
  }

  /** Размер крупного пикселя в метрах на расстоянии одного метра от камеры. */
  get pixelAngle(): number {
    return (2 * Math.tan((this.camera.fov * Math.PI) / 360)) / this.rows;
  }

  /** Погода, осадки и падающие листья. */
  animate(dt: number, leaves: LeafSource): void {
    windUniforms.uTime.value += dt * this.settings.wind.speed;
    if (this.climate !== this.target) {
      this.climate = blendClimate(this.climate, this.target, 1 - Math.exp(-dt * 2.2));
      if (JSON.stringify(this.climate) === JSON.stringify(this.target)) this.climate = this.target;
    }
    const c = this.climate;
    const gain = SKIES.find((s) => s.id === this.chosen)?.gain ?? 1;
    const bright = (0.75 * Math.max(0.3, gain)) / Math.max(1e-6, this.pipeline.exposure);
    this.lightning.update(dt, this.camera, c.thunder, bright);
    this.applyClimate();
    this.pipeline.glow.update(dt);
    const breeze = this.breeze;
    this.rain.update(dt, this.camera, this.rows * this.settings.pixel.smooth, c.rain, c.snowfall, breeze, bright);
    this.leafFall.update(dt, c.leafRate, breeze, leaves, this.camera.position, this.pixelAngle);
  }

  readonly pace = new Pace();

  private frame = 0;

  render(): void {
    this.resize();
    // Тени качаются медленно, им хватает каждого второго кадра. Это половина всей работы над тенями.
    if (++this.frame % 2 === 0 || this.view.eye.distanceTo(this.shadowEye) > 2 || this.view.dir.distanceTo(this.shadowDir) > 0.04) this.renderer.shadowMap.needsUpdate = true;
    if (this.renderer.shadowMap.needsUpdate) {
      this.shadowEye.copy(this.view.eye);
      this.shadowDir.copy(this.view.dir);
    }
    this.pipeline.render(this.scene, this.camera, this.canvas.width, this.canvas.height, this.pixelSize);
  }
}
