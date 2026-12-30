import { completeForest, type ForestDoc } from '../forest/types';
import { completeTree, type TreeParams } from '../tree/params';

export interface SavedTree { id: string; updated: number; params: TreeParams; thumb: string }

type StoreName = 'trees' | 'forests';

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('pixel-tree', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('trees', { keyPath: 'id' });
      req.result.createObjectStore('forests', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      opening = null;
      reject(req.error);
    };
  });
  return opening;
}

async function run<T>(store: StoreName, mode: IDBTransactionMode, action: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = action(tx.objectStore(store));
    // Ждём завершения транзакции: только после него запись действительно на диске.
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = tx.onabort = () => reject(tx.error ?? req.error);
  });
}

const safeThumb = (t: unknown): string => (typeof t === 'string' && t.startsWith('data:image/') ? t : '');

function completeSaved(raw: unknown): SavedTree {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  return {
    id: typeof r.id === 'string' ? r.id : crypto.randomUUID(),
    updated: typeof r.updated === 'number' ? r.updated : Date.now(),
    params: completeTree(r.params),
    thumb: safeThumb(r.thumb),
  };
}

export const library = {
  async trees(): Promise<SavedTree[]> {
    return (await run('trees', 'readonly', (s) => s.getAll())).map(completeSaved).sort((a, b) => b.updated - a.updated);
  },
  saveTree: (t: SavedTree) => run('trees', 'readwrite', (s) => s.put(t)),
  deleteTree: (id: string) => run('trees', 'readwrite', (s) => s.delete(id)),
  async forests(): Promise<ForestDoc[]> {
    return (await run('forests', 'readonly', (s) => s.getAll())).map(completeForest).sort((a, b) => b.updated - a.updated);
  },
  saveForest: (f: ForestDoc) => run('forests', 'readwrite', (s) => s.put(f)),
  deleteForest: (id: string) => run('forests', 'readwrite', (s) => s.delete(id)),
};

export interface LibraryFile { format: 'pixel-tree-library'; version: 1; trees: SavedTree[]; forests: ForestDoc[] }

export function parseLibraryFile(text: string): { trees: SavedTree[]; forests: ForestDoc[] } {
  const raw = JSON.parse(text) as Partial<LibraryFile>;
  if (raw?.format !== 'pixel-tree-library') throw new Error('Это не файл библиотеки деревьев');
  return {
    trees: (Array.isArray(raw.trees) ? raw.trees : []).map(completeSaved),
    forests: (Array.isArray(raw.forests) ? raw.forests : []).map(completeForest),
  };
}
