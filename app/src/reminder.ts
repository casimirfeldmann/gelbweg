// Marks exist only on this device, so point at Export once enough is at risk.
const KEY = "gelbweg.unsaved";
const MANY_CHANGES = 10;
const LONG_MS = 30 * 24 * 60 * 60 * 1000;

interface Unsaved {
  changes: number;
  since: number;
}

function read(): Unsaved | undefined {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null") ?? undefined;
  } catch {
    return undefined;
  }
}

export function needsBackup(): boolean {
  const unsaved = read();
  return !!unsaved && (unsaved.changes >= MANY_CHANGES || Date.now() - unsaved.since > LONG_MS);
}

export function noteChange(): void {
  const unsaved = read() ?? { changes: 0, since: Date.now() };
  localStorage.setItem(KEY, JSON.stringify({ ...unsaved, changes: unsaved.changes + 1 }));
}

export function noteExport(): void {
  localStorage.removeItem(KEY);
}
