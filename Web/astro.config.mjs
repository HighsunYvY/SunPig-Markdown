import { defineConfig } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  output: "static",
  build: { inlineStylesheets: "never" },
  // WKWebView loads local modules via a no-store scheme. Preloading shared
  // imports for a second feature would fetch the editor bundle again.
  vite: {
    plugins: [tailwindcss(), {
      name: "sunpig:local-imports",
      configEnvironment(name) {
        if (name === "client") return { build: { modulePreload: false } };
      }
    }],
    build: { target: "safari26" },
  },
  devToolbar: { enabled: false }
});
