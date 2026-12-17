import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "eights",
    compatibilityDate: "2026-05-02",
    compatibilityFlags: ["nodejs_compat"],
    observability: { enabled: true },
    assets: { notFoundHandling: "single-page-application" },
  },
});
