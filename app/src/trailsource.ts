import { EtagMismatch, FetchSource } from "pmtiles";

const ATTEMPTS = 4;

/**
 * Reads the trail tiles without the browser's HTTP cache and retries failures. With a cached,
 * outdated piece, GitHub Pages answers the next request with the whole 189 MB file, which the
 * library rejects; and if one of its first reads fails, no trails show until a reload.
 *
 * GitHub's servers also give the same file different ETags, which the library would take for a
 * changed file, so ETags are ignored. (After new trail data is deployed, reload an open app.)
 */
export class TrailSource extends FetchSource {
  constructor(url: string) {
    super(url);
    // The library's switch for never using the cache (it only sets it for Chrome on Windows).
    this.chromeWindowsNoCache = true;
  }

  override async getBytes(offset: number, length: number, signal?: AbortSignal) {
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await super.getBytes(offset, length, signal);
        return { ...response, etag: undefined };
      } catch (error) {
        // A changed file is the library's to handle, and an abort means nobody is waiting.
        if (error instanceof EtagMismatch || signal?.aborted || attempt === ATTEMPTS) throw error;
        await new Promise((resolve) => setTimeout(resolve, 500 * attempt ** 2));
      }
    }
  }
}
