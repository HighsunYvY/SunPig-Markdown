import base from "./astro.config.mjs";
import { defineConfig } from "astro/config";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Stamp the UI and the native package from the same release record.
const fromWeb = path => fileURLToPath(new URL(path, import.meta.url));
const releaseCode = execFileSync(process.platform === "win32" ? "python.exe" : "python3", [
  "-X", "utf8", fromWeb("../Scripts/release_code.py"), "--windows", fromWeb("../Windows/gen/package.json")
], { encoding: "utf8" }).trim();

// The shared editor speaks the same URL and message protocol as WKWebView.
// WebView2 maps schemes to loopback hosts. Adapt the literals only in this
// compilation, leaving the Mac distribution and its entry point independent.
const webview2 = {
  name: "sunpig:webview2",
  enforce: "pre",
  transform(source, id) {
    const path = id.replaceAll("\\", "/");
    if (!path.includes("/src/") || path.includes("/node_modules/") ||
        path.includes("/src/windows/") || !path.endsWith(".ts")) return;
    let code = source.replaceAll("sunpig-asset://local/", "http://sunpig-asset.localhost/local/")
      .replaceAll("sunpig-asset://data/", "http://sunpig-asset.localhost/data/")
      .replaceAll("⇧⌘", "Ctrl+Shift+").replaceAll("⌘", "Ctrl+");
    if (path.endsWith("/search.ts") || path.endsWith("/previewEdit.ts"))
      code = code.replaceAll(".metaKey", ".ctrlKey");
    if (code !== source) return { code, map: null };
  }
};

export default defineConfig({
  ...base,
  srcDir: "./windows",
  outDir: "./dist-windows",
  vite: {
    ...base.vite,
    define: { "import.meta.env.SUNPIG_RELEASE_CODE": JSON.stringify(releaseCode) },
    plugins: [...base.vite.plugins, webview2],
    build: { ...base.vite.build, target: "chrome120", sourcemap: false }
  }
});
