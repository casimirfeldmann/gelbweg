import { defineConfig } from "vite";

// Relative paths, so the build works under /gelbweg/ on GitHub Pages and at the root locally.
export default defineConfig({
  base: "./",
  appType: "mpa", // a missing data file must be a 404, as on GitHub Pages, not index.html
});
