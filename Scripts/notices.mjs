import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const web = resolve(import.meta.dirname, "../Web");
const read = file => readFileSync(file, "utf8").replaceAll("\r\n", "\n").trim();
const { packages } = JSON.parse(read(join(web, "package-lock.json")));
const records = new Map();
const noticeFile = /^(?:licen[cs]es?|copying|copyright(?:notice)?|notices?|ofl|third[-_ ]?party[-_ ]?(?:licen[cs]es?|notices?(?:text)?))(?:[-.][a-z0-9_-]+)*$/i;
const primary = /^(?:licen[cs]e|copying)/i;

function notices(dir) {
  const files = [];
  for (const sub of ["", "dist", "fonts", "dist/fonts"]) {
    const folder = join(dir, sub);
    if (!existsSync(folder)) continue;
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.isFile() && noticeFile.test(entry.name)) files.push(join(sub, entry.name));
    }
  }
  return files.sort();
}

// KaTeX publishes MIT text for the library. Its fonts carry separate OFL
// notices in the TrueType name table, shared by the WOFF and WOFF2 variants.
function fontNotices(dir) {
  const notices = new Set();
  for (const file of readdirSync(dir).filter(f => f.endsWith(".ttf")).sort()) {
    const buf = readFileSync(join(dir, file));
    const u16 = i => buf.readUInt16BE(i);
    const records = new Set();
    for (let i = 0; i < u16(4); i++) {
      const p = 12 + 16 * i;
      if (buf.toString("ascii", p, p + 4) !== "name") continue;
      const table = buf.readUInt32BE(p + 8);
      for (let j = 0; j < u16(table + 2); j++) {
        const rec = table + 6 + 12 * j;
        if (u16(rec) !== 3 || ![0, 13].includes(u16(rec + 6))) continue;
        const start = table + u16(table + 4) + u16(rec + 10);
        records.add(new TextDecoder("utf-16be").decode(buf.subarray(start, start + u16(rec + 8))).trim());
      }
    }
    const notice = [...records].join("\n");
    if (!notice.includes("SIL Open Font License, Version 1.1")) throw new Error("Check KaTeX font " + file);
    notices.add(notice);
  }
  if (!notices.size) throw new Error("Expected KaTeX TrueType fonts");
  return [...notices].join("\n\n");
}

for (const path of Object.keys(packages).sort()) {
  if (!path) continue;
  if (!path.startsWith("node_modules/") || path.split("/").includes("..")) throw new Error(path);
  const dir = join(web, path);
  const manifest = join(dir, "package.json");
  if (!existsSync(manifest) && packages[path].optional) continue;
  const pkg = JSON.parse(read(manifest));
  const id = pkg.name + "@" + pkg.version;
  if (pkg.version !== packages[path].version) throw new Error("Run npm ci in Web to resolve " + id);
  if (records.has(id)) continue;
  const files = notices(dir);
  const license = pkg.license || packages[path].license;
  if (typeof license !== "string") throw new Error("Check license for " + id);
  const texts = [id + " (" + license + ")"];
  if (!files.some(file => primary.test(file))) {
    const author = pkg.author?.name ?? pkg.author;
    const repo = pkg.repository?.url ?? pkg.repository;
    texts.push(["No separate license file in this package.", author, repo,
      "https://spdx.org/licenses/" + license + ".html"].filter(Boolean).join("\n"));
    const readme = join(dir, "README.md");
    if (existsSync(readme)) {
      const contents = read(readme);
      const notice = pkg.name.startsWith("@img/sharp-libvips-") ? contents
        : contents.split(/^## Licen[cs]e\s*$/im)[1]?.split(/^## /m)[0].trim();
      if (notice) texts.push(notice);
    }
  }
  for (const file of files) texts.push(read(join(dir, file)));
  if (pkg.name === "katex") {
    texts.push("KaTeX fonts (OFL-1.1)", fontNotices(join(dir, "dist/fonts")),
      "KaTeX SVG glyphs (OFL-1.1)\nCopyright (c) 2009-2010, Design Science, Inc. (<www.mathjax.org>)\nCopyright (c) 2014-2017 Khan Academy (<www.khanacademy.org>)",
      openFontLicense());
  }
  records.set(id, texts.join("\n\n"));
}
const header = "SunPig Markdown — Third-party notices\n\n" +
  "This inventory includes installed build tools as well as runtime dependencies.\n" +
  "Packages that omit a license file are listed with their declared license and source.";
const divider = "\n\n" + "=".repeat(72) + "\n\n";
process.stdout.write([header, ...records.values()].join(divider) + "\n");

// https://openfontlicense.org/open-font-license-official-text/
function openFontLicense() {
  return `SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.`;
}
