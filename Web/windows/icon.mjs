// Run node windows/icon.mjs from Web to rebuild the app and installer resources.
import { readFile, writeFile } from "node:fs/promises";
import sharp from "sharp";

const root = new URL("../../", import.meta.url);
const artwork = await readFile(new URL("Resources/SunPig-Glass.png", root));
const icons = new URL("Windows/icons/", root);
const sizes = [16, 20, 24, 28, 32, 36, 40, 44, 48, 60, 64, 72, 80, 96, 128, 256];

// Align the two nostrils with distinct pixels when the original highlights
// would blend together. The smaller sizes have no room for the lower arc.
function snout(size) {
  const x = Math.floor(size * 0.773) + 0.5;
  const y = Math.floor(size * 0.542) + 0.5;
  const dx = Math.max(1, size * 0.024);
  const width = Math.max(1.08, size * 0.029);
  const r = Math.max(2.1, size * 0.078);
  return `<g transform="translate(${x} ${y})">
    <ellipse rx="${r}" ry="${r * 0.78}" fill="white"/>
    ${[-dx, dx].map(d => `<ellipse transform="translate(${d} 0) rotate(-24)"
        rx="${width / 2}" ry="${width * 0.65}" fill="#66132b"/>`).join("")}
    ${size < 32 ? "" : `<path d="M${-r} ${r * 0.18} q${r * 0.28} ${r * 0.92} ${r * 1.36} ${r * 0.82}"
        stroke="#d43d24" stroke-width="${Math.max(0.76, size * 0.022)}" fill="none"/>`}
  </g>`;
}

async function render(size) {
  // Windows supplies its own spacing. Keep the entire rounded tile inside
  // the requested pixel grid, without the external macOS shadow or margin.
  const side = size <= 64 ? size : size * 0.94;
  const origin = (size - side) / 2 + side * 8 / 1254;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
      viewBox="0 0 ${size} ${size}" width="${size * 6}" height="${size * 6}">
    <path transform="scale(${size / 1024})" fill="white"
      d="M360 0H664C949 0 1024 75 1024 360V664C1024 949 949 1024 664 1024H360C75 1024 0 949 0 664V360C0 75 75 0 360 0Z"/>
    <image x="${origin}" y="${origin}" width="${side}" height="${side}"
        xlink:href="data:image/png;base64,${artwork.toString("base64")}"/>
    ${size <= 64 ? snout(size) : ""}
  </svg>`;
  return sharp(Buffer.from(svg)).resize(size, size).png().toBuffer();
}

const directory = Buffer.alloc(6 + 16 * sizes.length);
directory.writeUInt16LE(1, 2);
directory.writeUInt16LE(sizes.length, 4);
const images = [];
let offset = directory.length;
for (const [i, size] of sizes.entries()) {
  const image = await render(size);
  const entry = 6 + i * 16;
  directory[entry] = directory[entry + 1] = size & 255; // 256 is encoded as 0.
  directory.writeUInt16LE(1, entry + 4);
  directory.writeUInt16LE(32, entry + 6);
  directory.writeUInt32LE(image.length, entry + 8);
  directory.writeUInt32LE(offset, entry + 12);
  images.push(image);
  offset += image.length;
}
await writeFile(new URL("icon.ico", icons), Buffer.concat([directory, ...images]));
await writeFile(new URL("icon.png", icons), images.at(-1));
