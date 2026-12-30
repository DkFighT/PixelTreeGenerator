type Common = { path: string; label: string; hint?: string; when?: (root: unknown) => boolean };
export type Field =
  | (Common & { kind: 'range'; min: number; max: number; step: number; unit?: string })
  | (Common & { kind: 'select'; options: [string, string][] })
  | (Common & { kind: 'color' });
export interface Group {
  title: string;
  open?: boolean;
  fields: Field[];
  /** Кнопки готовых значений над ползунками: подпись и набор «путь: значение». */
  chips?: [string, Record<string, unknown>][];
}

type Dict = Record<string, unknown>;

export function readPath(root: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((o, k) => (o as Dict)[k], root);
}

export function writePath(root: unknown, path: string, value: unknown): void {
  const keys = path.split('.');
  const last = keys.pop()!;
  (keys.reduce<unknown>((o, k) => (o as Dict)[k], root) as Dict)[last] = value;
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

const decimals = (step: number): number => (String(step).split('.')[1] ?? '').length;
let uid = 0;

/**
 * Панель настроек по описанию полей.
 * onInput приходит во время перетаскивания, onCommit один раз в конце правки.
 */
export class Panel {
  private readonly sync: (() => void)[] = [];

  constructor(
    host: HTMLElement,
    groups: Group[],
    private readonly root: () => unknown,
    private readonly defaults: () => unknown,
    private readonly onInput: (path: string) => void,
    private readonly onCommit: (path: string) => void,
  ) {
    for (const g of groups) {
      const body = el('div', { className: 'group-body' });
      if (g.chips) body.append(this.chips(g.chips));
      for (const f of g.fields) body.append(this.row(f));
      const box = el('details', { className: 'group', open: g.open ?? false }, el('summary', {}, g.title), body);
      host.append(box);
    }
    this.refresh();
  }

  refresh(): void {
    for (const f of this.sync) f();
  }

  private chips(list: [string, Record<string, unknown>][]): HTMLElement {
    const box = el('div', { className: 'chips' });
    for (const [text, values] of list) {
      const paths = Object.keys(values);
      const b = el('button', { textContent: text });
      b.onclick = () => {
        for (const p of paths) writePath(this.root(), p, values[p]);
        this.refresh();
        this.onInput(paths[0]);
        this.onCommit(paths[0]);
      };
      this.sync.push(() => {
        const on = paths.every((p) => readPath(this.root(), p) === values[p]);
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
      });
      box.append(b);
    }
    return box;
  }

  private set(path: string, value: unknown, done: boolean): void {
    writePath(this.root(), path, value);
    this.refresh();
    this.onInput(path);
    if (done) this.onCommit(path);
  }

  private row(f: Field): HTMLElement {
    const id = `f${uid++}`;
    const label = el('label', { htmlFor: id, textContent: f.label });
    if (f.hint) label.title = f.hint;
    const row = el('div', { className: `row row-${f.kind}` }, label);
    const visible = () => {
      if (f.when) row.hidden = !f.when(this.root());
    };

    if (f.kind === 'range') {
      const range = el('input', { id, type: 'range', min: String(f.min), max: String(f.max), step: String(f.step) });
      const box = el('input', { type: 'number', className: 'num', min: String(f.min), max: String(f.max), step: String(f.step) });
      box.setAttribute('aria-label', `${f.label}, число`);
      range.title = 'Двойной щелчок вернёт исходное значение';
      range.oninput = () => this.set(f.path, Number(range.value), false);
      range.onchange = () => this.onCommit(f.path);
      range.ondblclick = () => this.set(f.path, readPath(this.defaults(), f.path), true);
      box.onchange = () => {
        const v = Number(box.value);
        if (box.value.trim() !== '' && Number.isFinite(v)) this.set(f.path, Math.min(f.max, Math.max(f.min, v)), true);
        else this.refresh();
      };
      this.sync.push(() => {
        const v = readPath(this.root(), f.path) as number;
        range.value = String(v);
        range.style.setProperty('--fill', `${((Number(range.value) - f.min) / (f.max - f.min)) * 100}%`);
        if (document.activeElement !== box) box.value = v.toFixed(decimals(f.step));
        visible();
      });
      row.append(box, range);
    } else if (f.kind === 'select') {
      const select = el('select', { id });
      for (const [value, text] of f.options) select.append(el('option', { value, textContent: text }));
      select.onchange = () => this.set(f.path, select.value, true);
      this.sync.push(() => {
        select.value = String(readPath(this.root(), f.path));
        visible();
      });
      row.append(select);
    } else {
      const input = el('input', { id, type: 'color' });
      input.oninput = () => this.set(f.path, input.value, false);
      input.onchange = () => this.onCommit(f.path);
      this.sync.push(() => {
        input.value = String(readPath(this.root(), f.path));
        visible();
      });
      row.append(input);
    }
    return row;
  }
}

let toastTimer = 0;
export function toast(text: string, bad = false): void {
  const box = document.getElementById('toast')!;
  box.textContent = text;
  box.className = bad ? 'show bad' : 'show';
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (box.className = ''), bad ? 6000 : 2600);
}

export function download(name: string, data: Blob | string): void {
  const url = typeof data === 'string' ? data : URL.createObjectURL(data);
  el('a', { href: url, download: name }).click();
  if (typeof data !== 'string') setTimeout(() => URL.revokeObjectURL(url), 5000);
}
