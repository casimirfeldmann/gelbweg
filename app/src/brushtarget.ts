import type { Piece } from "./marks";

/** What the brush works on: the saved marks, or the preview of an import. */
export interface BrushTarget {
  /** The pieces that Erase can remove. */
  pieces(): Piece[];
  add(pieces: Piece[]): void | Promise<unknown>;
  remove(pieces: Piece[]): void | Promise<unknown>;
}
