import type { Piece } from "./marks";

export function exportMarks(pieces: Piece[]): void {
  const blob = new Blob([JSON.stringify({ app: "gelbweg", version: 1, pieces })], {
    type: "application/json",
  });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `gelbweg-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

function isPiece(p: unknown): p is Piece {
  const q = p as Piece;
  return (
    Number.isSafeInteger(q?.pid) &&
    Number.isFinite(q.metres) &&
    Number.isFinite(q.cat) &&
    Number.isFinite(q.bfs) &&
    Array.isArray(q.coords) &&
    q.coords.length > 1 &&
    q.coords.every((c) => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]))
  );
}

export async function readBackup(file: File): Promise<Piece[]> {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    throw new Error("not a GPX file or a Gelbweg backup");
  }
  if (data?.app !== "gelbweg" || data.version !== 1 || !Array.isArray(data.pieces)) {
    throw new Error("Not a Gelbweg backup");
  }
  if (!data.pieces.every(isPiece)) throw new Error("The backup is damaged");
  return data.pieces;
}
