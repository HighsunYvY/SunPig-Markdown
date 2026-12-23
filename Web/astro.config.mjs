import { defineConfig } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  output: "static",
  build: { inlineStylesheets: "never" },
  vite: { plugins: [tailwindcss()], build: { target: "safari26" } },
  devToolbar: { enabled: false }
});
