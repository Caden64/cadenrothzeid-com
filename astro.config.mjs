import { defineConfig } from "astro/config";
import react from "@astrojs/react";

export default defineConfig({
  integrations: [react()],
  outDir: "./portfolio/dist",
  build: { format: "file" },
});
