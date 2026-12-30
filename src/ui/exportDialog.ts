import { windUniforms } from '../render/wind';
import { treeToGlb } from '../tree/exportGlb';
import { createTreeModel, type TreeModel } from '../tree/model';
import type { TreeParams } from '../tree/params';
import type { SpriteSheet, TreeView } from '../tree/treeView';
import { download, el, toast } from './controls';

interface Host {
  tree(): TreeParams;
  model(): TreeModel | null;
  view: TreeView;
  fileName(name: string): string;
}

type Kind = 'sprite' | 'sheet' | 'glb';
const NOTES: Record<Kind, string> = {
  sprite: 'Один кадр на прозрачном фоне. Дерево повёрнуто так же, как на экране.',
  sheet: 'Замкнутая анимация качания с текущей силой ветра. Рядом с PNG сохраняется JSON с кадрами в формате Aseprite.',
  glb: 'Модель в метрах, ось Y вверх, основание ствола в начале координат. Открывается в Unity, Godot и Blender. Сезон сохраняется, ветер и снег в модель не входят.',
};

/** Описание кадров, которое понимают Aseprite-импортёры Unity, Godot и Phaser. */
export function sheetJson(sheet: SpriteSheet, image: string): string {
  const { frames, canvas, duration, pivot, columns } = sheet;
  return JSON.stringify({
    frames: frames.map((frame, i) => ({
      filename: `sway ${i}`, frame, rotated: false, trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w: frame.w, h: frame.h }, sourceSize: { w: frame.w, h: frame.h }, duration,
    })),
    meta: {
      app: 'pixel-tree-generator', image, format: 'RGBA8888', size: { w: canvas.width, h: canvas.height }, scale: '1', columns, pivot,
      frameTags: [{ name: 'sway', from: 0, to: frames.length - 1, direction: 'forward' }],
    },
  }, null, 2);
}

export function exportDialog(host: Host): () => void {
  let kind: Kind = 'sprite';
  let timer = 0;
  const select = (label: string, options: [string, string][], value: string) => {
    const input = el('select');
    for (const [v, text] of options) input.append(el('option', { value: v, textContent: text }));
    input.value = value;
    const row = el('label', { className: 'row' }, el('span', {}, label), input);
    return { input, row };
  };
  const size = select('Высота дерева', [32, 48, 64, 96, 128, 192, 256, 384].map((s) => [String(s), `${s} px`]), '128');
  const frames = select('Кадров', [8, 12, 16, 24].map((s) => [String(s), String(s)]), '12');
  const length = select('Длина цикла', [['1.2', '1,2 с'], ['2', '2 с'], ['3', '3 с'], ['4', '4 с']], '2');
  const detail = select('Детализация', [['0', 'Полная'], ['2', 'Средняя'], ['4', 'Низкая'], ['5', 'Для дальнего плана']], '0');
  const info = el('p', { className: 'note' });
  const preview = el('canvas');
  const save = el('button', { className: 'main', textContent: 'Скачать' });
  const kinds = el('div', { className: 'kinds' });
  const tabs = ([['sprite', 'Спрайт'], ['sheet', 'Анимация'], ['glb', '3D (GLB)']] as [Kind, string][]).map(([id, text]) => {
    const b = el('button', { textContent: text, onclick: () => { kind = id; refresh(); } });
    kinds.append(b);
    return [id, b] as const;
  });
  const dialog = el('dialog', {}, el('h2', {}, 'Экспорт дерева'), kinds, size.row, frames.row, length.row, detail.row, preview, info,
    el('div', { className: 'actions' }, el('button', { textContent: 'Закрыть', onclick: () => dialog.close() }), save));
  document.body.append(dialog);
  dialog.onclose = () => clearInterval(timer);

  const makeSheet = (model: TreeModel) => host.view.sheet(model, Number(size.input.value), Number(frames.input.value), Number(length.input.value));

  function refresh(): void {
    clearInterval(timer);
    for (const [id, b] of tabs) {
      b.classList.toggle('on', id === kind);
      b.setAttribute('aria-pressed', String(id === kind));
    }
    size.row.hidden = kind === 'glb';
    frames.row.hidden = length.row.hidden = kind !== 'sheet';
    detail.row.hidden = kind !== 'glb';
    preview.hidden = kind === 'glb';
    info.textContent = NOTES[kind];
    const model = host.model();
    if (!model || kind === 'glb') return;
    const ctx = preview.getContext('2d')!;
    if (kind === 'sprite') {
      const s = host.view.sprite(model, Number(size.input.value));
      preview.width = s.width;
      preview.height = s.height;
      ctx.drawImage(s, 0, 0);
      return;
    }
    const sheet = makeSheet(model);
    const [first] = sheet.frames;
    preview.width = first.w;
    preview.height = first.h;
    info.textContent = `${NOTES.sheet} Кадр ${first.w}×${first.h}, весь лист ${sheet.canvas.width}×${sheet.canvas.height}.`;
    if (windUniforms.uWind.value.z < 0.1) info.textContent += ' Сейчас почти штиль, дерево будет стоять неподвижно.';
    let i = 0;
    const draw = () => {
      const f = sheet.frames[i++ % sheet.frames.length];
      ctx.clearRect(0, 0, f.w, f.h);
      ctx.drawImage(sheet.canvas, f.x, f.y, f.w, f.h, 0, 0, f.w, f.h);
    };
    draw();
    timer = window.setInterval(draw, sheet.duration);
  }
  for (const s of [size, frames, length]) s.input.onchange = refresh;

  const png = (canvas: HTMLCanvasElement): Promise<Blob> =>
    new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Холст не сохранился'))), 'image/png'));

  save.onclick = async () => {
    const model = host.model();
    if (!model) return;
    const name = host.fileName(host.tree().name);
    save.disabled = true;
    try {
      if (kind === 'sprite') {
        download(`${name}-${size.input.value}px.png`, await png(host.view.sprite(model, Number(size.input.value))));
      } else if (kind === 'sheet') {
        const sheet = makeSheet(model);
        const file = `${name}-sway-${sheet.frames.length}x${sheet.frames[0].w}x${sheet.frames[0].h}`;
        download(`${file}.png`, await png(sheet.canvas));
        download(`${file}.json`, new Blob([sheetJson(sheet, `${file}.png`)], { type: 'application/json' }));
      } else {
        const lod = Number(detail.input.value);
        const full = lod === 0 ? model : createTreeModel(host.tree(), lod + 1);
        try {
          download(`${name}.glb`, await treeToGlb(full, lod));
        } finally {
          if (full !== model) full.dispose();
        }
      }
      toast('Файл готов');
    } catch (e) {
      console.error(e);
      toast('Экспорт не получился', true);
    } finally {
      save.disabled = false;
    }
  };

  return () => {
    refresh();
    dialog.showModal();
  };
}
