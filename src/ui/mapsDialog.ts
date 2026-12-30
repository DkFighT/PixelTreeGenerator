import { heightField, heightTo16, mapFile, paintMap, readHeightmap, type HeightField, type MapKind } from '../forest/maps';
import type { Terrain } from '../forest/terrain';
import { download, el, toast } from './controls';

interface Host {
  terrain: Terrain;
  sculpt(): Float32Array | null;
  name(): string;
  /** Новая карта высот принята. */
  load(map: Uint16Array): void;
}

const KINDS: [MapKind, string, string][] = [
  ['height', 'Высоты', 'PNG 16 бит: чёрный это самая низкая точка, белый самая высокая.'],
  ['normal', 'Нормали', 'Карта нормалей рельефа, зелёный канал вверх (OpenGL).'],
  ['albedo', 'Цвет', 'Цвет земли без света, с тенью под кронами.'],
  ['splat', 'Покрытия', 'Каналы: красный трава, зелёный почва, синий камень, альфа песок. Где всё по нулям, там снег.'],
  ['ao', 'Затенение', 'Сколько неба видно из каждой точки: тёмные впадины и светлые гребни.'],
];

export function mapsDialog(host: Host): () => void {
  let kind: MapKind = 'height';
  let field: HeightField | null = null;
  const preview = el('canvas');
  const info = el('p', { className: 'note' });
  const kinds = el('div', { className: 'kinds' });
  const tabs = KINDS.map(([id, text]) => {
    const b = el('button', { textContent: text, onclick: () => { kind = id; refresh(); } });
    kinds.append(b);
    return [id, b] as const;
  });
  const size = el('select');
  for (const n of [257, 513, 1025]) size.append(el('option', { value: String(n), textContent: `${n}×${n}` }));
  size.value = '513';
  size.onchange = () => refresh();
  const file = el('input', { type: 'file', accept: '.png,.jpg,.jpeg,.webp,.raw,.r16', hidden: true });
  const save = el('button', { className: 'main', textContent: 'Скачать PNG' });
  const raw = el('button', { textContent: 'Скачать RAW', title: '16 бит без заголовка, для ландшафтов Unity и Unreal' });
  const dialog = el('dialog', {}, el('h2', {}, 'Карты ландшафта'), kinds, el('label', { className: 'row' }, el('span', {}, 'Размер'), size), preview, info, file,
    el('div', { className: 'actions' },
      el('button', { textContent: 'Загрузить карту высот', title: 'PNG, JPG или RAW: участок примет форму карты', onclick: () => file.click() }),
      el('button', { textContent: 'Закрыть', onclick: () => dialog.close() }), raw, save));
  document.body.append(dialog);
  dialog.onclose = () => (field = null);

  const sample = (): HeightField => {
    const n = Number(size.value);
    if (field?.n !== n) field = heightField(host.terrain, n, host.sculpt());
    return field;
  };

  function refresh(): void {
    for (const [id, b] of tabs) {
      b.classList.toggle('on', id === kind);
      b.setAttribute('aria-pressed', String(id === kind));
    }
    raw.hidden = kind !== 'height';
    // Для просмотра хватает малой карты, полная считается при скачивании.
    const f = heightField(host.terrain, 257, host.sculpt());
    preview.width = preview.height = f.n;
    const image = new ImageData(f.n, f.n);
    if (kind === 'height') heightTo16(f).forEach((v, i) => image.data.set([v >> 8, v >> 8, v >> 8, 255], i * 4));
    else {
      const map = paintMap(kind, host.terrain, f);
      const step = kind === 'splat' ? 4 : 3;
      for (let i = 0; i < f.n * f.n; i++) {
        const sand = kind === 'splat' ? map[i * step + 3] : 0;
        image.data.set([map[i * step] + sand, map[i * step + 1] + sand, map[i * step + 2], 255], i * 4);
      }
    }
    preview.getContext('2d')!.putImageData(image, 0, 0);
    info.textContent = `${KINDS.find(([id]) => id === kind)![2]} Участок ${host.terrain.half * 2}×${host.terrain.half * 2} м, высоты от ${f.min.toFixed(1)} до ${f.max.toFixed(1)} м, верх карты это север.`;
  }

  const guard = async (button: HTMLButtonElement, work: () => Promise<void>) => {
    button.disabled = true;
    try {
      // Даём кнопке погаснуть до долгого расчёта.
      await new Promise((done) => setTimeout(done, 30));
      await work();
    } catch (e) {
      console.error(e);
      toast(e instanceof Error && /[а-я]/i.test(e.message) ? e.message : 'С картой не получилось', true);
    } finally {
      button.disabled = false;
    }
  };

  save.onclick = () => guard(save, async () => {
    const f = sample();
    download(`${host.name()}-${kind}-${f.n}.png`, await mapFile(kind, host.terrain, f));
    toast('Карта готова');
  });
  raw.onclick = () => guard(raw, async () => {
    const f = sample();
    download(`${host.name()}-height-${f.n}.r16`, new Blob([heightTo16(f) as Uint16Array<ArrayBuffer>]));
    toast(`Высота ландшафта в движке: ${(f.max - f.min).toFixed(1)} м`);
  });
  file.onchange = () => {
    const chosen = file.files?.[0];
    file.value = '';
    if (chosen) void guard(save, async () => {
      host.load(await readHeightmap(chosen));
      dialog.close();
      toast('Карта высот загружена. Размах высот меняется ползунком «Высота рельефа»');
    });
  };

  return () => {
    refresh();
    dialog.showModal();
  };
}
