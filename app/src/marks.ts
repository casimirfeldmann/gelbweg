// Walked pieces, kept in IndexedDB. Each mark carries its geometry, so it stays visible and
// can be matched again after swisstopo changes a trail.

export interface Piece {
  pid: number;
  metres: number;
  cat: number;
  bfs: number;
  coords: [number, number][];
}

interface Change {
  added: Piece[];
  removed: Piece[];
}

const STORE = "marks";

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function committed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}

export class Marks {
  private readonly history: Change[] = [];
  /** Called after every change the user makes. */
  onChange: () => void = () => {};

  private constructor(
    private readonly db: IDBDatabase,
    private readonly pieces: Map<number, Piece>,
  ) {}

  static async open(): Promise<Marks> {
    // The name is specific because every project site under one github.io shares storage.
    const request = indexedDB.open("gelbweg", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "pid" });
    const db = await done(request);
    const all: Piece[] = await done(db.transaction(STORE).objectStore(STORE).getAll());
    return new Marks(db, new Map(all.map((p) => [p.pid, p])));
  }

  has(pid: number): boolean {
    return this.pieces.has(pid);
  }

  all(): Piece[] {
    return [...this.pieces.values()];
  }

  get canUndo(): boolean {
    return this.history.length > 0;
  }

  async remove(pieces: Piece[]): Promise<void> {
    const removed = pieces.filter((p) => this.has(p.pid));
    if (removed.length > 0) await this.record({ added: [], removed });
  }

  async add(pieces: Piece[]): Promise<number> {
    const added = pieces.filter((p) => !this.has(p.pid));
    if (added.length > 0) await this.record({ added, removed: [] });
    return added.length;
  }

  /** For data updates: not something to undo, and earlier changes no longer apply. */
  async replace(removed: Piece[], added: Piece[]): Promise<void> {
    await this.apply({ added, removed });
    this.history.length = 0;
  }

  async undo(): Promise<void> {
    const change = this.history.at(-1);
    if (!change) return;
    await this.apply({ added: change.removed, removed: change.added });
    this.history.pop();
    this.onChange();
  }

  private async record(change: Change): Promise<void> {
    await this.apply(change);
    this.history.push(change);
    this.onChange();
  }

  private async apply({ added, removed }: Change): Promise<void> {
    const tx = this.db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    for (const p of added) store.put(p);
    for (const p of removed) store.delete(p.pid);
    await committed(tx);
    for (const p of added) this.pieces.set(p.pid, p);
    for (const p of removed) this.pieces.delete(p.pid);
  }
}
