import * as THREE from 'three';

/**
 * Порядок рисования: сначала то, что ближе и чаще закрывает остальное.
 * Картинка от него не зависит, но закрытые пиксели видеокарта тогда не раскрашивает.
 */
export const ORDER = { tree: 1, plants: 5, grass: 6, land: 7, meadow: 8, remote: 9, farLand: 10 };

/** Запас по углу и по расстоянию: он покрывает поворот и сдвиг камеры между пересчётами. */
const SLACK_ANGLE = 0.09;
const SLACK = 1.2;

/** Лучей по кругу, шагов вдоль луча, первый шаг в метрах и во сколько раз растёт каждый следующий. */
const RAYS = 512;
const STEPS = 58;
const FIRST = 14;
const GROW = 1.1;
const LOG_GROW = Math.log(GROW);

/**
 * Что закрыто холмами. По лучам вокруг камеры запоминается, как высоко земля поднимается над горизонтом
 * к каждому расстоянию; предмет спрятан, если он целиком ниже этой линии на всех своих лучах.
 * Луч считается, только когда про него спросили: за спиной камеры лучи не нужны.
 */
export class Horizon {
  private readonly slope = new Float32Array(RAYS * STEPS);
  private readonly eye = new THREE.Vector3(1e9, 0, 0);
  private readonly known = new Uint8Array(RAYS);
  private heightAt: (x: number, z: number) => number = () => -Infinity;

  /** Земля изменилась: линию нужно пересчитать. */
  reset(): void {
    this.eye.set(1e9, 0, 0);
  }

  /** true, если линия начата заново. Допуск на сдвиг камеры учтён запасом по высоте. */
  update(eye: THREE.Vector3, heightAt: (x: number, z: number) => number): boolean {
    if (this.eye.distanceTo(eye) < 0.7) return false;
    this.eye.copy(eye);
    this.heightAt = heightAt;
    this.known.fill(0);
    return true;
  }

  private trace(a: number): void {
    this.known[a] = 1;
    const { eye } = this;
    const cos = Math.cos((a / RAYS) * Math.PI * 2);
    const sin = Math.sin((a / RAYS) * Math.PI * 2);
    let top = -Infinity;
    let d = FIRST;
    for (let k = 0; k < STEPS; k++, d *= GROW) {
      top = Math.max(top, (this.heightAt(eye.x + cos * d, eye.z + sin * d) - 2 - d * 0.01 - eye.y) / d);
      this.slope[a * STEPS + k] = top;
    }
  }

  /** Целиком ли спрятан столб с верхом top и радиусом r. */
  hides(x: number, top: number, z: number, r: number): boolean {
    const dx = x - this.eye.x;
    const dz = z - this.eye.z;
    // Math.hypot заметно медленнее корня, а вызовов тут тысячи.
    const dist = Math.sqrt(dx * dx + dz * dz);
    const near = dist - r - 1;
    if (near <= FIRST) return false;
    const rise = top + 1.5 - this.eye.y;
    const slope = rise / (rise > 0 ? near : dist + r + 1);
    const k = Math.min(STEPS - 1, Math.floor(Math.log(near / FIRST) / LOG_GROW));
    const mid = (Math.atan2(dz, dx) / (Math.PI * 2)) * RAYS;
    const half = (Math.asin(Math.min(1, (r + 1) / dist)) / (Math.PI * 2)) * RAYS;
    for (let a = Math.floor(mid - half) - 1; a <= Math.ceil(mid + half) + 1; a++) {
      const ray = ((a % RAYS) + RAYS) % RAYS;
      if (!this.known[ray]) this.trace(ray);
      if (this.slope[ray * STEPS + k] <= slope) return false;
    }
    return true;
  }
}

/** То, что видит камера. Проверка шара стоит трёх скалярных произведений, поэтому годится для тысяч деревьев. */
export class View {
  /** Для сравнения и отладки: считать видимым всё. */
  off = false;
  /** Линия холмов; null там, где земля ровная. */
  horizon: Horizon | null = null;
  /** Направление на солнце: от него зависит, чьи тени дотянутся до кадра. */
  readonly sun = new THREE.Vector3(0, 1, 0);
  readonly eye = new THREE.Vector3();
  readonly dir = new THREE.Vector3(0, 0, -1);
  private readonly right = new THREE.Vector3(1, 0, 0);
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly frustum = new THREE.Frustum();
  private readonly matrix = new THREE.Matrix4();
  private cosH = 1;
  private sinH = 0;
  private cosV = 1;
  private sinV = 0;

  set(camera: THREE.PerspectiveCamera): void {
    camera.updateMatrixWorld();
    camera.matrixWorld.extractBasis(this.right, this.up, this.dir);
    this.dir.negate();
    this.eye.setFromMatrixPosition(camera.matrixWorld);
    const tan = Math.tan((camera.fov * Math.PI) / 360) / camera.zoom;
    const h = Math.min(1.55, Math.atan(tan * camera.aspect) + SLACK_ANGLE);
    const v = Math.min(1.55, Math.atan(tan) + SLACK_ANGLE);
    [this.cosH, this.sinH, this.cosV, this.sinV] = [Math.cos(h), Math.sin(h), Math.cos(v), Math.sin(v)];
    this.frustum.setFromProjectionMatrix(this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  }

  sphere(x: number, y: number, z: number, radius: number): boolean {
    if (this.off) return true;
    const r = radius + SLACK;
    const { eye, dir, right, up } = this;
    const dx = x - eye.x;
    const dy = y - eye.y;
    const dz = z - eye.z;
    const deep = dx * dir.x + dy * dir.y + dz * dir.z;
    if (deep < -r) return false;
    if (Math.abs(dx * right.x + dy * right.y + dz * right.z) * this.cosH - deep * this.sinH > r) return false;
    return Math.abs(dx * up.x + dy * up.y + dz * up.z) * this.cosV - deep * this.sinV <= r;
  }

  /** В кадре и не за холмом. */
  seen(x: number, y: number, z: number, radius: number): boolean {
    return this.off || (this.sphere(x, y, z, radius) && !this.horizon?.hides(x, y + radius, z, radius));
  }

  /** Для тех, кто бросает тень: виден сам или видна его тень. */
  cast(x: number, y: number, z: number, radius: number): boolean {
    return this.sphere(x, y, z, radius) || shadowSeen(this, this.sun, x, y, z, radius);
  }

  /** Точная проверка для больших кусков земли: их пересматривают каждый кадр, запас не нужен. */
  box(b: THREE.Box3): boolean {
    if (this.off) return true;
    if (!this.frustum.intersectsBox(b)) return false;
    return !this.horizon?.hides((b.min.x + b.max.x) / 2, b.max.y, (b.min.z + b.max.z) / 2, Math.hypot(b.max.x - b.min.x, b.max.z - b.min.z) / 2);
  }
}

/** Попадает ли шар в карту теней: она квадратная, если смотреть со стороны солнца. */
export function inShadowMap(sun: THREE.Vector3, center: THREE.Vector3, extent: number, x: number, y: number, z: number, radius: number): boolean {
  const flat = Math.sqrt(sun.x * sun.x + sun.z * sun.z) || 1e-6;
  const dx = x - center.x;
  const dy = y - center.y;
  const dz = z - center.z;
  const most = extent + radius + 3;
  if (Math.abs(dx * sun.z - dz * sun.x) / flat > most) return false;
  return Math.abs(dy * flat - (sun.y * (dx * sun.x + dz * sun.z)) / flat) <= most;
}

/**
 * Попадёт ли в кадр тень предмета, которого самого в кадре нет.
 * Шар проносится от предмета вдоль солнечных лучей до земли, с запасом на склон, уходящий вниз.
 */
export function shadowSeen(view: View, sun: THREE.Vector3, x: number, y: number, z: number, radius: number): boolean {
  const length = Math.min(320, (radius * 2.6 + 12) / Math.max(0.08, sun.y));
  const steps = Math.min(80, Math.ceil(length / radius));
  for (let i = 1; i <= steps; i++) {
    const t = (length * i) / steps;
    if (view.sphere(x - sun.x * t, y - sun.y * t, z - sun.z * t, radius)) return true;
  }
  return false;
}

/**
 * Мелочь вроде травы и цветов: разложена по квадратам, и на видеокарту уходят только видимые.
 * Полный набор хранится в памяти, поэтому поворот камеры ничего не пересаживает.
 */
export class CulledBatch {
  private readonly matrix: Float32Array;
  private readonly color: Float32Array;
  private sorted = { matrix: new Float32Array(0), color: new Float32Array(0) };
  private cells: { from: number; count: number; x: number; y: number; z: number; r: number; seen: boolean; away: boolean }[] = [];
  /** Тот же предмет попроще: он рисуется в квадратах дальше from метров. */
  readonly far: THREE.InstancedMesh | null;
  private stale = true;
  /** Сколько экземпляров посажено всего, вместе с невидимыми. */
  total = 0;

  /** pad: насколько предмет выступает за свою точку; simple: форма для далёких квадратов. */
  constructor(readonly mesh: THREE.InstancedMesh, private readonly room: number, private readonly side: number, private readonly pad: number, simple: THREE.BufferGeometry | null = null, private readonly from = Infinity) {
    this.far = simple && new THREE.InstancedMesh(simple, mesh.material, room);
    if (this.far) {
      this.far.castShadow = mesh.castShadow;
      this.far.receiveShadow = mesh.receiveShadow;
      this.far.renderOrder = mesh.renderOrder + 0.01;
      this.far.setColorAt(0, new THREE.Color(1, 1, 1));
      this.far.count = 0;
      this.far.frustumCulled = false;
      this.far.matrixAutoUpdate = false;
    }
    this.matrix = new Float32Array(room * 16);
    this.color = new Float32Array(room * 3);
    mesh.setColorAt(0, new THREE.Color(1, 1, 1));
    mesh.count = 0;
    mesh.frustumCulled = false;
  }

  /** Все наборы, которые нужно добавить в сцену. */
  get meshes(): THREE.InstancedMesh[] {
    return this.far ? [this.mesh, this.far] : [this.mesh];
  }

  clear(): void {
    this.total = 0;
  }

  /** false, если места больше нет. */
  put(matrix: ArrayLike<number>, color: ArrayLike<number>): boolean {
    if (this.total >= this.room) return false;
    this.matrix.set(matrix, this.total * 16);
    this.color.set(color, this.total * 3);
    this.total++;
    return true;
  }

  /** Вызывается после посадки: раскладывает экземпляры по квадратам. */
  seal(): void {
    const { matrix, color, side, total } = this;
    // Сортировка подсчётом: сначала размеры и границы квадратов, потом каждый экземпляр сразу на своё место.
    const slots = new Map<number, number>();
    const home = new Uint32Array(total);
    const low: number[] = [];
    const high: number[] = [];
    const size: number[] = [];
    for (let i = 0; i < total; i++) {
      const k = i * 16 + 12;
      const key = (Math.floor(matrix[k] / side) + 5000) * 10007 + Math.floor(matrix[k + 2] / side) + 5000;
      let slot = slots.get(key);
      if (slot === undefined) {
        slot = size.length;
        slots.set(key, slot);
        size.push(0);
        low.push(Infinity, Infinity, Infinity);
        high.push(-Infinity, -Infinity, -Infinity);
      }
      home[i] = slot;
      size[slot]++;
      for (let a = 0; a < 3; a++) {
        const v = matrix[k + a];
        if (v < low[slot * 3 + a]) low[slot * 3 + a] = v;
        if (v > high[slot * 3 + a]) high[slot * 3 + a] = v;
      }
    }
    let from = 0;
    this.cells = size.map((count, n) => {
      const [x0, y0, z0, x1, y1, z1] = [...low.slice(n * 3, n * 3 + 3), ...high.slice(n * 3, n * 3 + 3)];
      const cell = { from, count, seen: false, away: false, x: (x0 + x1) / 2, y: (y0 + y1) / 2, z: (z0 + z1) / 2, r: Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2 + this.pad };
      from += count;
      return cell;
    });
    if (this.sorted.color.length < total * 3) this.sorted = { matrix: new Float32Array(this.room * 16), color: new Float32Array(this.room * 3) };
    const next = this.cells.map((c) => c.from);
    const { matrix: toMatrix, color: toColor } = this.sorted;
    for (let i = 0; i < total; i++) {
      const n = next[home[i]]++;
      for (let a = 0; a < 16; a++) toMatrix[n * 16 + a] = matrix[i * 16 + a];
      for (let a = 0; a < 3; a++) toColor[n * 3 + a] = color[i * 3 + a];
    }
    this.stale = true;
  }

  cull(view: View): void {
    let changed = this.stale;
    const { eye } = view;
    const reach = (c: { x: number; y: number; z: number; r: number }) => Math.sqrt((c.x - eye.x) ** 2 + (c.y - eye.y) ** 2 + (c.z - eye.z) ** 2) - c.r;
    for (const c of this.cells) {
      // Тень из-за холма может быть видна, поэтому холмы прячут только то, что тени не бросает.
      const seen = this.mesh.castShadow ? view.cast(c.x, c.y, c.z, c.r) : view.seen(c.x, c.y, c.z, c.r);
      if (seen !== c.seen) changed = true;
      c.seen = seen;
      if (!seen || !this.far) continue;
      // Небольшой запас, чтобы квадрат на границе не переключался туда и обратно.
      const away = reach(c) > this.from * (c.away ? 0.92 : 1);
      if (away !== c.away) changed = true;
      c.away = away;
    }
    if (!changed) return;
    this.stale = false;
    const { sorted } = this;
    for (const mesh of this.meshes) mesh.count = 0;
    // Ближние квадраты рисуются первыми: закрытое ими видеокарта уже не раскрашивает.
    const gap = (c: { x: number; z: number }) => (c.x - eye.x) ** 2 + (c.z - eye.z) ** 2;
    this.cells.sort((a, b) => gap(a) - gap(b));
    for (const c of this.cells) {
      if (!c.seen) continue;
      const mesh = c.away ? this.far! : this.mesh;
      const matrix = mesh.instanceMatrix.array as Float32Array;
      const color = mesh.instanceColor!.array as Float32Array;
      const n = mesh.count;
      matrix.set(sorted.matrix.subarray(c.from * 16, (c.from + c.count) * 16), n * 16);
      color.set(sorted.color.subarray(c.from * 3, (c.from + c.count) * 3), n * 3);
      mesh.count = n + c.count;
    }
    for (const mesh of this.meshes) upload(mesh, mesh.count);
  }
}

/** На видеокарту уходит только занятая часть буферов. */
export function upload(mesh: THREE.InstancedMesh, count: number): void {
  if (count === 0) return;
  for (const [data, width] of [[mesh.instanceMatrix, 16], [mesh.instanceColor!, 3]] as const) {
    data.clearUpdateRanges();
    data.addUpdateRange(0, count * width);
    data.needsUpdate = true;
  }
}
