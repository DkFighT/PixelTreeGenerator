import '@fontsource/press-start-2p/cyrillic-400.css';
import '@fontsource/press-start-2p/latin-400.css';
import './style.css';
import * as THREE from 'three';
import { clamp } from './core/random';
import { applyBiome, BIOMES, type Biome } from './forest/biomes';
import { ForestView, type Tool } from './forest/forestView';
import { completeForest, DEFAULT_FOREST, packMap, type ForestDoc } from './forest/types';
import { library, parseLibraryFile, type LibraryFile, type SavedTree } from './library/store';
import { climateUniforms, inSummer, WEATHER } from './render/climate';
import { SKIES } from './render/environment';
import { PALETTES } from './render/palettes';
import { DEFAULT_SCENE, Stage, type SceneSettings } from './render/stage';
import { windUniforms } from './render/wind';
import { mixTrees } from './tree/mixTrees';
import { createTreeModel } from './tree/model';
import { completeTree, mergeKnown, PRESETS, type TreeParams } from './tree/params';
import { TreeView } from './tree/treeView';
import { download, el, Panel, toast } from './ui/controls';
import { exportDialog } from './ui/exportDialog';
import { mapsDialog } from './ui/mapsDialog';
import { FOREST_GROUPS, SCENERY_GROUPS, sceneGroups, TREE_GROUPS } from './ui/schema';

type Mode = 'tree' | 'forest';
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const SESSION = 'pixel-tree-session';
const FOREST_DRAFT = 'pixel-tree-forest';
const AROUND = 'pixel-tree-around';

function readStorage(key: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
    return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const session = readStorage(SESSION);
const sceneSettings: SceneSettings = structuredClone(DEFAULT_SCENE);
mergeKnown(sceneSettings as unknown as Record<string, unknown>, session.scene);
if (!SKIES.some((s) => s.id === sceneSettings.light.sky)) sceneSettings.light.sky = DEFAULT_SCENE.light.sky;
if (!PALETTES.some((p) => p.id === sceneSettings.pixel.palette)) sceneSettings.pixel.palette = 'none';
if (!WEATHER.some(([id]) => id === sceneSettings.weather.type)) sceneSettings.weather.type = 'clear';

let mode: Mode = session.mode === 'forest' ? 'forest' : 'tree';
let tree: TreeParams = completeTree(session.tree ?? PRESETS[0]);
let treeId: string | null = typeof session.treeId === 'string' ? session.treeId : null;
let baseline: TreeParams = structuredClone(tree);
let savedTrees: SavedTree[] = [];
let savedForests: ForestDoc[] = [];

function starterForest(): ForestDoc {
  const pick = (name: string, weight: number, scale = 1) => {
    const p = PRESETS.find((x) => x.name === name)!;
    return { key: `preset:${name}`, name, params: structuredClone(p), weight, scale };
  };
  return completeForest({ name: 'Мой лес', settings: DEFAULT_FOREST, species: [pick('Ель', 1), pick('Берёза', 0.7), pick('Дуб', 0.6)] });
}

const draft = readStorage(FOREST_DRAFT);
let forest: ForestDoc = Array.isArray(draft.species) ? completeForest(draft) : starterForest();

const stage = new Stage($<HTMLCanvasElement>('view'), sceneSettings);
const treeView = new TreeView(stage);
const forestView = new ForestView(stage);
/** Пейзаж вокруг дерева в редакторе. Это отдельный лес, на режим «Лес» он не влияет. */
const aroundView = new ForestView(stage);
stage.scene.add(treeView.group, forestView.group, aroundView.group);
const aroundDraft = readStorage(AROUND);
const freshAround = (): ForestDoc => {
  const doc = completeForest({ name: 'Вокруг дерева' });
  applyBiome(doc, BIOMES[0]);
  return doc;
};
let around: ForestDoc = aroundDraft.doc ? completeForest(aroundDraft.doc) : freshAround();
let aroundOn = aroundDraft.on !== false;
/** Насколько дерево выделено на фоне пейзажа. */
const aroundLook = { focus: typeof aroundDraft.focus === 'number' ? clamp(aroundDraft.focus, 0, 1) : 0.5 };
/** Вид воды меняется прямо в шейдере: ни землю, ни лес пересобирать не нужно. */
const isWaterLook = (path: string): boolean => path.startsWith('water.') || path === 'colors.water';
let aroundDirty: 'none' | 'plant' | 'terrain' | 'load' = 'load';
let aroundWork: Generator<void> | null = null;
forestView.onHorizon = () => updateStats();

// ---------- отложенная работа: не чаще раза в кадр ----------

let treeDirty = true;
let forestDirty: 'none' | 'plant' | 'terrain' | 'load' = 'load';
const views: Partial<Record<Mode, { eye: THREE.Vector3; target: THREE.Vector3 }>> = {};
let framed = false;

let saveTimer = 0;
function persist(): void {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(flush, 500);
}
function flush(): void {
  clearTimeout(saveTimer);
  try {
    localStorage.setItem(SESSION, JSON.stringify({ mode, tree, treeId, scene: sceneSettings }));
    localStorage.setItem(AROUND, JSON.stringify({ on: aroundOn, focus: aroundLook.focus, doc: around }));
    localStorage.setItem(FOREST_DRAFT, JSON.stringify({ ...forest, thumb: '' }));
  } catch (e) {
    console.warn('Черновик не сохранён', e);
  }
}
window.addEventListener('pagehide', flush);

// ---------- история правок дерева ----------

const past: string[] = [];
const future: string[] = [];
let present = JSON.stringify(tree);

function commitTree(): void {
  const next = JSON.stringify(tree);
  if (next !== present) {
    past.push(present);
    if (past.length > 100) past.shift();
    future.length = 0;
    present = next;
  }
  updateBar();
  persist();
}

function travel(from: string[], to: string[]): void {
  const step = from.pop();
  if (!step) return;
  to.push(present);
  present = step;
  tree = JSON.parse(step) as TreeParams;
  showTree();
}

function showTree(): void {
  treeDirty = true;
  treePanel.refresh();
  nameInput.value = tree.name;
  seedInput.value = String(tree.seed);
  updateBar();
  persist();
}

function openTree(params: TreeParams, id: string | null): void {
  tree = structuredClone(params);
  baseline = structuredClone(params);
  treeId = id;
  commitTree();
  showTree();
  framed = false;
  renderLeft();
}

// ---------- правая панель ----------

const treePanel = new Panel($('page-tree'), TREE_GROUPS, () => tree, () => baseline, () => (treeDirty = true), commitTree);

const biomeBox = el('div', { className: 'stack' });
const speciesBox = el('div', { className: 'stack' });
$('page-forest').append(biomeBox, speciesBox);
let relief = forest.settings.terrain.kind;
const forestPanel = new Panel(
  $('page-forest'), FOREST_GROUPS, () => forest.settings, () => DEFAULT_FOREST,
  (path) => {
    if (path === 'terrain.kind') {
      const { terrain } = forest.settings;
      if (terrain.kind === 'map' && !forest.heightmap) {
        // Своей карты ещё нет: оставляем прежний рельеф и предлагаем её загрузить.
        terrain.kind = relief;
        forestPanel.refresh();
        openMaps();
        return;
      }
      relief = terrain.kind;
    }
    if (isWaterLook(path)) return;
    if (path.startsWith('terrain') || path.startsWith('colors')) forestDirty = forestDirty === 'load' ? 'load' : 'terrain';
    else if (forestDirty === 'none') forestDirty = 'plant';
  },
  persist,
);

const aroundBox = el('div', { className: 'stack' });
const aroundRest = el('div');
$('page-around').append(aroundBox, aroundRest);
new Panel(aroundRest, [{ title: 'Главное дерево', open: true, fields: [
  { kind: 'range', path: 'focus', label: 'Выделить на фоне', min: 0, max: 1, step: 0.01, hint: 'Лёгкая дымка сразу за деревом отделяет крону от леса' },
] }], () => aroundLook, () => ({ focus: 0.5 }), () => {}, persist);
const aroundPanel = new Panel(
  aroundRest, SCENERY_GROUPS, () => around.settings, () => DEFAULT_FOREST,
  (path) => {
    if (isWaterLook(path)) return;
    if (path.startsWith('terrain') || path.startsWith('colors')) aroundDirty = aroundDirty === 'load' ? 'load' : 'terrain';
    else if (aroundDirty === 'none') aroundDirty = 'plant';
  },
  persist,
);

function renderAround(): void {
  const view = el('div', { className: 'chips' });
  for (const [on, text] of [[true, 'Пейзаж'], [false, 'Простая поляна']] as const) {
    const b = el('button', { textContent: text, className: aroundOn === on ? 'on' : '', onclick: () => {
      aroundOn = on;
      framed = false;
      renderAround();
      persist();
    } });
    b.setAttribute('aria-pressed', String(aroundOn === on));
    view.append(b);
  }
  const reload = () => {
    aroundDirty = 'load';
    aroundWork = null;
    aroundPanel.refresh();
    persist();
  };
  const biomes = el('div', { className: 'chips' });
  for (const b of BIOMES) biomes.append(el('button', { textContent: b.label, onclick: () => {
    applyBiome(around, b);
    reload();
  } }));
  aroundBox.replaceChildren(el('div', { className: 'head' }, el('h2', {}, 'Вокруг дерева')), view);
  if (aroundOn) aroundBox.append(biomes, el('div', { className: 'actions' }, el('button', { textContent: '⚄ Другая местность', title: 'Те же настройки, другие холмы и горы', onclick: () => {
    around.settings.seed = Math.floor(Math.random() * 100000);
    reload();
  } })));
  else aroundBox.append(el('p', { className: 'note' }, 'Без гор и леса: меньше нагрузка на видеокарту.'));
  aroundRest.hidden = !aroundOn;
}

/** Держит пейзаж в согласии с деревом и настройками. Возвращает true, когда его уже можно показывать. */
function tendAround(): boolean {
  const { model } = treeView;
  if (!aroundOn || !model) return false;
  // Лес отступает дальше точки, с которой дерево видно целиком. Шаг в 12 м, чтобы не пересаживать его на каждое движение ползунка.
  const view = (model.height * 0.62) / Math.tan((stage.camera.fov * Math.PI) / 360) + model.radius;
  const stand = {
    clear: Math.min(74, Math.ceil((view * 1.5 + 8) / 12) * 12),
    near: Math.ceil(Math.max(3, model.radius * 0.75 + 1.5)),
    bare: Math.round(Math.max(0.6, tree.trunk.radius * 2.4) * 4) / 4,
    crown: Math.ceil(model.radius),
  };
  if (aroundView.setStand(stand) && aroundDirty === 'none') aroundDirty = 'terrain';
  if (aroundDirty === 'load') {
    aroundWork ??= aroundView.prepare(around);
    if (!aroundWork.next().done) return aroundView.ready;
    aroundWork = null;
    aroundView.load(around);
  } else if (aroundDirty === 'terrain') aroundView.rebuildTerrain();
  else if (aroundDirty === 'plant') aroundView.replant();
  aroundDirty = 'none';
  return aroundView.ready;
}

const scenePanel = new Panel(
  $('page-scene'), sceneGroups([...SKIES.map((s): [string, string] => [s.id, s.label]), ['custom', 'Своя HDRI…']]),
  () => sceneSettings, () => DEFAULT_SCENE,
  (path) => {
    if (path === 'light.sky' || path === 'weather.type') void changeSky(sceneSettings.light.sky);
    else stage.apply();
  },
  (path) => {
    // Уровни у деревьев меняются сразу, а граница простых крон пересчитывается, когда ползунок отпустили.
    if (path === 'detail.distance') {
      if (forestDirty === 'none') forestDirty = 'plant';
      if (aroundDirty === 'none') aroundDirty = 'plant';
    }
    persist();
  },
);

const hdrInput = el('input', { type: 'file', accept: '.hdr', hidden: true });
document.body.append(hdrInput);
let lastSky = sceneSettings.light.sky;
let customReady = false;

async function changeSky(id: string): Promise<void> {
  if (id === 'custom' && !customReady) {
    sceneSettings.light.sky = lastSky;
    scenePanel.refresh();
    hdrInput.click();
    return;
  }
  try {
    await stage.useSky(id);
    lastSky = id;
  } catch (e) {
    console.error(e);
    sceneSettings.light.sky = lastSky;
    scenePanel.refresh();
    toast('Не удалось загрузить небо', true);
  }
}

hdrInput.onchange = async () => {
  const file = hdrInput.files?.[0];
  hdrInput.value = '';
  if (!file) return;
  const url = URL.createObjectURL(file);
  try {
    await stage.registerSky('custom', url);
    customReady = true;
    sceneSettings.light.sky = 'custom';
    await changeSky('custom');
    scenePanel.refresh();
    toast(`Небо из файла ${file.name}`);
  } catch (e) {
    console.error(e);
    toast('Файл не читается. Нужна HDRI в формате .hdr', true);
  } finally {
    URL.revokeObjectURL(url);
  }
};
$('page-scene').append(el('div', { className: 'chips' }, el('button', { textContent: 'Загрузить свою HDRI (.hdr)', onclick: () => hdrInput.click() })));

let tab: 'main' | 'around' | 'scene' = 'main';
function renderTabs(): void {
  if (tab === 'around' && mode !== 'tree') tab = 'main';
  $('tab-around').hidden = mode !== 'tree';
  $('tab-around').setAttribute('aria-selected', String(tab === 'around'));
  $('page-around').hidden = tab !== 'around';
  $('tab-main').textContent = mode === 'tree' ? 'Дерево' : 'Лес';
  $('tab-main').setAttribute('aria-selected', String(tab === 'main'));
  $('tab-scene').setAttribute('aria-selected', String(tab === 'scene'));
  $('page-tree').hidden = tab !== 'main' || mode !== 'tree';
  $('page-forest').hidden = tab !== 'main' || mode !== 'forest';
  $('page-scene').hidden = tab !== 'scene';
}
$('tab-main').onclick = () => { tab = 'main'; renderTabs(); };
$('tab-around').onclick = () => { tab = 'around'; renderTabs(); };
$('tab-scene').onclick = () => { tab = 'scene'; renderTabs(); };

// ---------- миниатюры ----------

const presetThumbs = new Map<string, string>();
let skyReady = false;

function shoot(params: TreeParams): string {
  const model = createTreeModel(params, 1);
  try {
    return inSummer(() => treeView.sprite(model, 88).toDataURL());
  } finally {
    model.dispose();
  }
}

const thumbOf = (key: string): string =>
  key.startsWith('preset:') ? presetThumbs.get(key.slice(7)) ?? '' : savedTrees.find((t) => t.id === key)?.thumb ?? '';

/** Рисует по одной миниатюре заготовки за кадр, чтобы запуск не подвисал. */
function nextPresetThumb(): void {
  const p = PRESETS.find((x) => !presetThumbs.has(x.name));
  if (!p) return;
  presetThumbs.set(p.name, shoot(p));
  document.querySelectorAll<HTMLImageElement>('img[data-key]').forEach((img) => {
    if (img.dataset.key === `preset:${p.name}`) setShot(img, thumbOf(img.dataset.key));
  });
}

function setShot(img: HTMLImageElement, src: string): void {
  if (src) img.src = src;
  else img.removeAttribute('src');
}

function shot(key: string, className = 'shot'): HTMLImageElement {
  const img = el('img', { className, alt: '' });
  img.dataset.key = key;
  setShot(img, thumbOf(key));
  return img;
}

// ---------- левая панель ----------

const nameInput = el('input', { type: 'text', maxLength: 60, value: tree.name });
nameInput.setAttribute('aria-label', 'Название дерева');
nameInput.oninput = () => (tree.name = nameInput.value);
nameInput.onchange = () => {
  tree.name = nameInput.value.trim() || 'Дерево';
  nameInput.value = tree.name;
  commitTree();
};

/** Кнопка удаления, которая просит второй щелчок. */
function dropButton(label: string, act: () => void): HTMLButtonElement {
  const b = el('button', { className: 'drop', textContent: '×', title: label });
  b.setAttribute('aria-label', label);
  let timer = 0;
  b.onclick = () => {
    if (b.classList.contains('armed')) return act();
    b.classList.add('armed');
    b.textContent = 'Удалить?';
    timer = window.setTimeout(() => {
      b.classList.remove('armed');
      b.textContent = '×';
    }, 2500);
  };
  b.onblur = () => {
    clearTimeout(timer);
    b.classList.remove('armed');
    b.textContent = '×';
  };
  return b;
}

/** Лес отличается от сохранённого в библиотеке или ещё не сохранён, но уже правлен. */
function forestUnsaved(): boolean {
  const core = (f: ForestDoc) => JSON.stringify([f.name, f.settings, f.species, f.manual, f.erased, f.sculpt, f.heightmap]);
  return core(forest) !== core(savedForests.find((f) => f.id === forest.id) ?? starterForest());
}

/** Открывает другой лес; если текущий не сохранён, просит второй щелчок. */
function leaveForest(button: HTMLButtonElement, next: () => ForestDoc): void {
  if (forestUnsaved() && !button.classList.contains('armed')) {
    button.classList.add('armed');
    toast(`«${forest.name}» не сохранён. Щёлкни ещё раз, чтобы открыть другой без сохранения`, true);
    setTimeout(() => button.classList.remove('armed'), 5000);
    return;
  }
  openForest(next());
}

async function guard(action: () => Promise<void>, failure: string): Promise<void> {
  try {
    await action();
  } catch (e) {
    console.error(e);
    toast(failure, true);
  }
}

const saveTree = (asNew: boolean) => guard(async () => {
  const id = asNew || !treeId ? crypto.randomUUID() : treeId;
  const item: SavedTree = { id, updated: Date.now(), params: structuredClone(tree), thumb: shoot(tree) };
  await library.saveTree(item);
  treeId = id;
  baseline = structuredClone(tree);
  savedTrees = await library.trees();
  const kin = forest.species.filter((s) => s.key === id);
  for (const s of kin) {
    s.params = structuredClone(tree);
    s.name = tree.name;
  }
  if (kin.length) {
    if (forestDirty === 'none') forestDirty = 'plant';
    renderSpecies();
  }
  renderLeft();
  persist();
  toast(`«${tree.name}» в библиотеке`);
}, 'Не удалось сохранить дерево в браузере');

const saveForest = () => guard(async () => {
  forest.updated = Date.now();
  forest.thumb = snapshotSmall();
  await library.saveForest(structuredClone(forest));
  savedForests = await library.forests();
  renderLeft();
  persist();
  toast(`«${forest.name}» сохранён`);
}, 'Не удалось сохранить лес в браузере');

function snapshotSmall(): string {
  stage.render();
  const c = el('canvas', { width: 192, height: 108 });
  const ctx = c.getContext('2d')!;
  const src = stage.canvas;
  const k = Math.min(src.width / 192, src.height / 108);
  ctx.drawImage(src, (src.width - 192 * k) / 2, (src.height - 108 * k) / 2, 192 * k, 108 * k, 0, 0, 192, 108);
  return c.toDataURL('image/png');
}

const importInput = el('input', { type: 'file', accept: '.json', hidden: true });
document.body.append(importInput);
importInput.onchange = () => guard(async () => {
  const file = importInput.files?.[0];
  importInput.value = '';
  if (!file) return;
  const data = parseLibraryFile(await file.text());
  for (const t of data.trees) await library.saveTree(t);
  for (const f of data.forests) await library.saveForest(f);
  savedTrees = await library.trees();
  savedForests = await library.forests();
  renderLeft();
  renderSpecies();
  toast(`Загружено деревьев: ${data.trees.length}, лесов: ${data.forests.length}`);
}, 'Файл не похож на библиотеку деревьев');

function exportLibrary(): void {
  const data: LibraryFile = { format: 'pixel-tree-library', version: 1, trees: savedTrees, forests: savedForests };
  download('pixel-tree-library.json', new Blob([JSON.stringify(data)], { type: 'application/json' }));
}

function treeCard(key: string, params: TreeParams, saved: SavedTree | null): HTMLElement {
  const active = mode === 'tree' ? saved !== null && saved.id === treeId : forest.species.some((s) => s.key === key);
  const pick = el('button', { className: 'pick' }, shot(key), el('span', { className: 'name', textContent: params.name }));
  if (mode === 'forest') pick.setAttribute('aria-pressed', String(active));
  pick.onclick = () => (mode === 'tree' ? openTree(params, saved?.id ?? null) : toggleSpecies(key, params));
  const card = el('div', { className: active ? 'card on' : 'card' }, pick);
  if (saved && mode === 'tree') {
    card.append(dropButton(`Удалить «${params.name}» из библиотеки`, () => void guard(async () => {
      await library.deleteTree(saved.id);
      if (treeId === saved.id) treeId = null;
      savedTrees = await library.trees();
      renderLeft();
      persist();
    }, 'Не удалось удалить')));
  }
  return card;
}

function renderLeft(): void {
  const host = $('left');
  const keep = host.querySelector('.scroll')?.scrollTop ?? 0;
  host.replaceChildren();
  const scroll = el('div', { className: 'scroll' });

  if (mode === 'tree') {
    host.append(el('div', { className: 'stack' }, nameInput,
      el('button', { className: 'main', textContent: treeId ? 'Сохранить изменения' : 'Сохранить в библиотеку', onclick: () => void saveTree(false) }),
      ...(treeId ? [el('button', { textContent: 'Сохранить копией', onclick: () => void saveTree(true) })] : [])));
  } else {
    const title = el('input', { type: 'text', maxLength: 60, value: forest.name });
    title.setAttribute('aria-label', 'Название леса');
    title.oninput = () => (forest.name = title.value);
    title.onchange = persist;
    const fresh = el('button', { textContent: 'Новый лес' });
    fresh.onclick = () => leaveForest(fresh, starterForest);
    host.append(el('div', { className: 'stack' }, title,
      el('button', { className: 'main', textContent: 'Сохранить лес', onclick: () => void saveForest() }),
      fresh));
    if (savedForests.length) {
      const cards = el('div', { className: 'cards' });
      for (const f of savedForests) {
        const img = el('img', { className: 'shot wide', alt: '' });
        setShot(img, f.thumb);
        const pick = el('button', { className: 'pick' }, img, el('span', { className: 'name', textContent: f.name }));
        pick.onclick = () => leaveForest(pick, () => structuredClone(f));
        cards.append(el('div', { className: f.id === forest.id ? 'card on' : 'card' }, pick, dropButton(`Удалить лес «${f.name}»`, () => void guard(async () => {
          await library.deleteForest(f.id);
          savedForests = await library.forests();
          renderLeft();
        }, 'Не удалось удалить'))));
      }
      scroll.append(el('div', { className: 'head' }, el('h2', {}, 'Мои леса')), cards);
    }
  }

  scroll.append(el('div', { className: 'head' }, el('h2', {}, 'Мои деревья')));
  if (savedTrees.length) scroll.append(el('div', { className: 'cards' }, ...savedTrees.map((t) => treeCard(t.id, t.params, t))));
  else scroll.append(el('p', { className: 'note' }, mode === 'tree' ? 'Здесь появятся сохранённые деревья. Из них потом собирается лес.' : 'Сохрани дерево в режиме «Дерево», и его можно будет посадить здесь.'));
  scroll.append(el('div', { className: 'head' }, el('h2', {}, 'Заготовки')));
  if (mode === 'forest') scroll.append(el('p', { className: 'note' }, 'Щелчок добавляет породу в лес или убирает её.'));
  scroll.append(el('div', { className: 'cards' }, ...PRESETS.map((p) => treeCard(`preset:${p.name}`, p, null))));

  host.append(scroll, el('div', { className: 'stack' }, el('div', { className: 'two' },
    el('button', { textContent: 'Из файла', title: 'Загрузить библиотеку из файла', onclick: () => importInput.click() }),
    el('button', { textContent: 'В файл', title: 'Сохранить всю библиотеку в файл', disabled: !savedTrees.length && !savedForests.length, onclick: exportLibrary }))));
  scroll.scrollTop = keep;
}

// ---------- лес ----------

/** Лес до последней смены биома: её можно отменить. */
let beforeBiome: string | null = null;

function renderBiomes(): void {
  const chips = el('div', { className: 'chips' });
  for (const b of BIOMES) chips.append(el('button', { textContent: b.label, onclick: () => chooseBiome(b) }));
  biomeBox.replaceChildren(el('div', { className: 'head' }, el('h2', {}, 'Биом')), chips);
  const row = el('div', { className: 'actions' });
  if (beforeBiome) row.append(el('button', { textContent: 'Вернуть прежний', title: 'Отменить смену биома', onclick: () => {
    openForest(completeForest(JSON.parse(beforeBiome!)));
  } }));
  row.append(el('button', { textContent: 'Карты высот и нормалей', onclick: () => openMaps() }));
  biomeBox.append(row);
}

function chooseBiome(b: Biome): void {
  const before = JSON.stringify(forest);
  const replaced = applyBiome(forest, b);
  openForest(forest);
  beforeBiome = before;
  renderBiomes();
  toast(replaced ? `Биом: ${b.label}` : `Биом: ${b.label}. Породы деревьев остались твои`);
}

function openForest(doc: ForestDoc): void {
  forest = doc;
  relief = doc.settings.terrain.kind;
  beforeBiome = null;
  renderBiomes();
  forestDirty = 'load';
  views.forest = undefined;
  framed = false;
  forestPanel.refresh();
  seedInput.value = String(forest.settings.seed);
  renderLeft();
  renderSpecies();
  persist();
}

function changedSpecies(): void {
  if (forestDirty === 'none') forestDirty = 'plant';
  renderSpecies();
  renderLeft();
  persist();
}

function toggleSpecies(key: string, params: TreeParams): void {
  const at = forest.species.findIndex((s) => s.key === key);
  if (at >= 0) forest.species.splice(at, 1);
  else if (forest.species.length >= 10) return toast('В одном лесу помещается до 10 пород', true);
  else forest.species.push({ key, name: params.name, params: structuredClone(params), weight: 1, scale: 1 });
  changedSpecies();
}

function renderSpecies(): void {
  speciesBox.replaceChildren(el('div', { className: 'head' }, el('h2', {}, 'Породы в лесу')));
  if (!forest.species.length) speciesBox.append(el('p', { className: 'note' }, 'Пока пусто. Выбери деревья в библиотеке слева.'));
  for (const s of forest.species) {
    const box = el('div', { className: 'species' }, el('header', {}, shot(s.key, ''), el('span', {}, s.name),
      el('button', { textContent: 'Убрать', onclick: () => {
        forest.species = forest.species.filter((x) => x !== s);
        changedSpecies();
      } })));
    speciesBox.append(box);
    const rows = el('div');
    box.append(rows);
    new Panel(rows, [{ title: 'Доля и размер', fields: [
      { kind: 'range', path: 'weight', label: 'Доля', min: 0, max: 3, step: 0.05 },
      { kind: 'range', path: 'scale', label: 'Размер', min: 0.2, max: 2.5, step: 0.01 },
    ] }], () => s, () => ({ weight: 1, scale: 1 }), () => {
      if (forestDirty === 'none') forestDirty = 'plant';
    }, persist);
  }
}

// ---------- нижняя панель ----------

let tool: Tool = 'view';
let radius = 7;
const seedInput = el('input', { className: 'seed', type: 'number', min: '0', max: '999999', step: '1' });
seedInput.setAttribute('aria-label', 'Зерно генерации');
seedInput.onchange = () => setSeed(Math.min(999999, Math.max(0, Math.floor(Number(seedInput.value) || 0))));

function setSeed(seed: number): void {
  if (mode === 'tree') {
    tree.seed = seed;
    treeDirty = true;
    commitTree();
  } else {
    forest.settings.seed = seed;
    forestDirty = 'terrain';
    persist();
  }
  seedInput.value = String(seed);
}

const undoButton = el('button', { textContent: '↶', title: 'Отменить (Ctrl+Z)', onclick: () => travel(past, future) });
const redoButton = el('button', { textContent: '↷', title: 'Вернуть (Ctrl+Shift+Z)', onclick: () => travel(future, past) });
undoButton.setAttribute('aria-label', 'Отменить');
redoButton.setAttribute('aria-label', 'Вернуть');
const stats = el('span', { id: 'stats' });
/** Частота кадров. В подсказке видно, кто не успевает: процессор или видеокарта. */
const speed = el('span', { id: 'speed' });

const fileName = (s: string): string => s.trim().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase() || 'picture';

function savePicture(): void {
  stage.render();
  stage.canvas.toBlob((b) => b && download(`${fileName(mode === 'tree' ? tree.name : forest.name)}.png`, b));
}

const openExport = exportDialog({
  tree: () => tree,
  model: () => treeView.model,
  view: treeView,
  fileName,
});

const openMaps = mapsDialog({
  terrain: forestView.terrain,
  sculpt: () => (forest.sculpt ? Float32Array.from(forest.sculpt) : null),
  name: () => fileName(forest.name),
  load(map) {
    forest.heightmap = packMap(map);
    forest.settings.terrain.kind = relief = 'map';
    forest.sculpt = null;
    forestDirty = 'load';
    forestPanel.refresh();
    persist();
  },
});

const TOOLS: [Tool, string, string][] = [
  ['view', 'Обзор', 'Вращение камеры'],
  ['plant', 'Посадить', 'Рисуй по земле: вырастут деревья выбранных пород'],
  ['erase', 'Стереть', 'Убирает деревья и кусты под кистью'],
  ['raise', 'Поднять', 'Поднимает рельеф'],
  ['lower', 'Опустить', 'Опускает рельеф'],
];

function setTool(t: Tool): void {
  tool = t;
  stage.canvas.classList.toggle('brush', t !== 'view');
  // С кистью левая кнопка рисует, камера остаётся на правой и средней.
  stage.controls.mouseButtons.LEFT = t === 'view' ? THREE.MOUSE.ROTATE : null;
  stage.controls.mouseButtons.RIGHT = t === 'view' ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
  stage.controls.touches.ONE = t === 'view' ? THREE.TOUCH.ROTATE : null;
  forestView.showRing(null, 0);
  renderBar();
}

function renderBar(): void {
  const dice = el('button', { textContent: '⚄ Новое зерно', title: 'Другой экземпляр с теми же настройками', onclick: () => setSeed(Math.floor(Math.random() * 100000)) });
  const camera = el('button', { textContent: 'Камера', title: 'Вернуть камеру на место', onclick: () => (framed = false) });
  const photo = el('button', { textContent: 'Снимок', title: 'Сохранить кадр в PNG', onclick: savePicture });
  if (mode === 'tree') {
    $('bar').replaceChildren(
      undoButton, redoButton, seedInput, dice,
      el('button', { textContent: 'Случайное дерево', onclick: () => openTree(mixTrees(Math.floor(Math.random() * 1e9), TREE_GROUPS), null) }),
      camera, photo,
      el('button', { className: 'main', textContent: 'Экспорт дерева', title: 'Спрайт, анимация или 3D-модель', onclick: openExport }),
      stats, speed,
    );
  } else {
    const size = el('input', { type: 'range', min: '2', max: '25', step: '0.5', value: String(radius) });
    size.setAttribute('aria-label', 'Размер кисти');
    size.style.setProperty('--fill', `${((radius - 2) / 23) * 100}%`);
    size.oninput = () => {
      radius = Number(size.value);
      size.style.setProperty('--fill', `${((radius - 2) / 23) * 100}%`);
    };
    const tools = TOOLS.map(([id, text, title]) => {
      const b = el('button', { textContent: text, title, className: id === tool ? 'on' : '', onclick: () => setTool(id) });
      b.setAttribute('aria-pressed', String(id === tool));
      return b;
    });
    const reset = el('button', { textContent: 'Сбросить кисть', title: 'Убрать все ручные посадки, вырубки и правки рельефа', onclick: () => {
      if (!reset.classList.contains('armed')) {
        reset.classList.add('armed');
        reset.textContent = 'Точно сбросить?';
        return;
      }
      Object.assign(forest, { manual: [], erased: [], sculpt: null });
      forestDirty = 'load';
      persist();
      renderBar();
    } });
    $('bar').replaceChildren(...tools, el('div', { className: 'cell' }, 'Кисть', size), reset, seedInput, dice, camera, photo, stats, speed);
  }
  updateBar();
}

function updateBar(): void {
  undoButton.disabled = !past.length;
  redoButton.disabled = !future.length;
}

const fmt = new Intl.NumberFormat('ru-RU');
function updateStats(): void {
  const m = treeView.model;
  stats.textContent = mode === 'tree'
    ? m ? `${fmt.format(m.stats.leaves)} листьев, ${fmt.format(Math.round(m.stats.triangles / 1000))} тыс. треугольников` : ''
    : `Деревьев: ${fmt.format(forestView.trees.length)}${forestView.distant ? `, вдали ещё ${fmt.format(forestView.distant)}` : ''}`;
}

// ---------- кисть ----------

const caster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let painting = false;
let hover = false;
let lastStroke = 0;

function aim(e: PointerEvent): void {
  const box = stage.canvas.getBoundingClientRect();
  pointer.set(((e.clientX - box.left) / box.width) * 2 - 1, 1 - ((e.clientY - box.top) / box.height) * 2);
}

stage.canvas.addEventListener('pointermove', (e) => { aim(e); hover = true; });
stage.canvas.addEventListener('pointerleave', () => (hover = false));
stage.canvas.addEventListener('pointerdown', (e) => {
  aim(e);
  stage.canvas.focus({ preventScroll: true });
  if (mode === 'forest' && tool !== 'view' && e.button === 0) {
    painting = true;
    hover = true;
    lastStroke = 0;
    stage.canvas.setPointerCapture(e.pointerId);
  }
});
function stopPainting(): void {
  if (!painting) return;
  painting = false;
  if (tool === 'raise' || tool === 'lower') forestView.commitSculpt();
  persist();
}
window.addEventListener('pointerup', stopPainting);
window.addEventListener('pointercancel', stopPainting);

function brush(now: number): void {
  if (mode !== 'forest' || tool === 'view') return;
  caster.setFromCamera(pointer, stage.camera);
  const at = hover || painting ? forestView.pick(caster.ray) : null;
  forestView.showRing(at, radius);
  const pause = tool === 'plant' ? 160 : tool === 'erase' ? 80 : 30;
  if (painting && at && now - lastStroke > pause) {
    lastStroke = now;
    forestView.stroke(tool, at, radius, tool === 'plant' ? 0.8 : 0.6);
    updateStats();
  }
}

// ---------- клавиатура ----------

const keys = new Set<string>();
const typing = (t: EventTarget | null): boolean => t instanceof HTMLInputElement && t.type !== 'range' && t.type !== 'color';

window.addEventListener('keydown', (e) => {
  if (typing(e.target)) return;
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ' && mode === 'tree') {
    e.preventDefault();
    if (e.shiftKey) travel(future, past);
    else travel(past, future);
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.code === 'KeyH') document.body.classList.toggle('bare');
  keys.add(e.code);
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => keys.clear());

function fly(dt: number): void {
  if (mode !== 'forest' || !keys.size) return;
  const axis = (a: string, b: string) => (keys.has(a) ? 1 : 0) - (keys.has(b) ? 1 : 0);
  const forward = axis('KeyW', 'KeyS');
  const side = axis('KeyD', 'KeyA');
  const lift = axis('KeyE', 'KeyQ');
  if (!forward && !side && !lift) return;
  const { camera, controls } = stage;
  const dir = camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize();
  const right = new THREE.Vector3(-dir.z, 0, dir.x);
  const speed = dt * Math.max(9, camera.position.distanceTo(controls.target) * 0.7) * (keys.has('ShiftLeft') ? 2.5 : 1);
  const move = dir.multiplyScalar(forward).add(right.multiplyScalar(side)).add(new THREE.Vector3(0, lift, 0)).multiplyScalar(speed);
  camera.position.add(move);
  controls.target.add(move);
}

// ---------- режимы и главный цикл ----------

function setMode(next: Mode): void {
  if (next !== mode) {
    views[mode] = { eye: stage.camera.position.clone(), target: stage.controls.target.clone() };
    mode = next;
    const v = views[mode];
    if (v) {
      stage.camera.position.copy(v.eye);
      stage.controls.target.copy(v.target);
      framed = true;
    } else framed = false;
  }
  stage.leafFall.clear();
  $('mode-tree').setAttribute('aria-selected', String(mode === 'tree'));
  $('mode-forest').setAttribute('aria-selected', String(mode === 'forest'));
  treeView.group.visible = mode === 'tree';
  forestView.group.visible = mode === 'forest';
  seedInput.value = String(mode === 'tree' ? tree.seed : forest.settings.seed);
  setTool('view');
  renderTabs();
  renderLeft();
  updateStats();
  persist();
}
$('mode-tree').onclick = () => setMode('tree');
$('mode-forest').onclick = () => setMode('forest');

let last = performance.now();
let frames = 0;
let busy = 0;
let speedAt = 0;
function loop(now: number): void {
  requestAnimationFrame(loop);
  const began = performance.now();
  stage.pace.tick(now - last);
  const dt = clamp((now - last) / 1000, 0, 0.1);
  last = now;
  if (mode === 'tree' && treeDirty) {
    treeDirty = false;
    treeView.setTree(tree);
    updateStats();
  }
  if (mode === 'forest' && forestDirty !== 'none') {
    const work = forestDirty;
    forestDirty = 'none';
    if (work === 'load') forestView.load(forest);
    else if (work === 'terrain') forestView.rebuildTerrain();
    else forestView.replant();
    updateStats();
  }
  const view = mode === 'tree' ? treeView : forestView;
  treeView.scenic = aroundOn;
  if (!framed) {
    stage.resize();
    view.frame();
    framed = true;
  }
  fly(dt);
  stage.controls.update();
  brush(now);
  stage.resize();
  const scenery = mode === 'tree' && tendAround();
  aroundView.group.visible = scenery;
  treeView.plain = !scenery;
  treeView.floor = scenery ? (x, z) => aroundView.ground(x, z) : () => 0;
  const gap = stage.camera.position.distanceTo(stage.controls.target) + (treeView.model?.radius ?? 0);
  stage.pipeline.setFocus(gap + 3, scenery ? aroundLook.focus * 0.6 : 0);
  view.update();
  // Пейзаж обновляется и пока спрятан: так он достраивает горы.
  if (mode === 'tree' && aroundOn && aroundView.doc) aroundView.update();
  if (mode === 'forest') forestView.live(dt);
  else if (scenery) aroundView.live(dt);
  else climateUniforms.uClouds.value.z = 0;
  stage.animate(dt, view);
  stage.render();
  busy += (performance.now() - began - busy) * 0.05;
  if (now - speedAt > 500) {
    speedAt = now;
    speed.textContent = `${Math.round(1000 / stage.pace.interval)} к/с`;
    speed.title = `Кадр ${stage.pace.interval.toFixed(1)} мс, из них процессор ${busy.toFixed(1)} мс. Видеокарта: ${stage.gpu}`;
  }
  if (skyReady && ++frames % 4 === 0) nextPresetThumb();
}

async function start(): Promise<void> {
  setMode(mode);
  if (/swiftshader|llvmpipe|software|basic render/i.test(stage.gpu)) toast('Браузер рисует без видеокарты, поэтому кадров мало. Включите аппаратное ускорение в настройках браузера.');
  renderSpecies();
  renderBiomes();
  renderAround();
  requestAnimationFrame(loop);
  await changeSky(sceneSettings.light.sky);
  skyReady = true;
  await guard(async () => {
    [savedTrees, savedForests] = await Promise.all([library.trees(), library.forests()]);
    if (treeId && !savedTrees.some((t) => t.id === treeId)) treeId = null;
    renderLeft();
    renderSpecies();
  }, 'Библиотека недоступна: браузер запретил хранение данных');
}

void start();

if (import.meta.env.DEV) {
  Object.assign(window, { app: { stage, treeView, forestView, aroundView, get around() { return around; }, get tree() { return tree; }, get forest() { return forest; }, openTree, PRESETS, sceneSettings, setMode, windUniforms } });
}
