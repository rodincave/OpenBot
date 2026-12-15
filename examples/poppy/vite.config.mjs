import { resolve } from "node:path";
import tailwind from "@tailwindcss/vite";
import { defineConfig } from "vite";
export default defineConfig({
  root: "ui",
  plugins: [tailwind()],
  resolve: {
    alias: { "@": resolve("../../app/src") },
    dedupe: [
      "react",
      "react-dom",
      "@base-ui/react",
      "clsx",
      "class-variance-authority",
      "tailwind-merge",
    ],
  },
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    cssCodeSplit: false,
    assetsInlineLimit: 16000,
    rolldownOptions: {
      output: { entryFileNames: "client.js", assetFileNames: "client.[ext]" },
    },
  },
});
