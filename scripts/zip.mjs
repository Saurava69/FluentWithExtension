// Build the Chrome Web Store upload zip from `dist/`.
//
// We don't depend on the system `zip` binary (CI containers + WSL
// often don't have it) — instead we use a tiny Node script that
// walks `dist/` and writes a deflate-compressed zip with a deterministic
// file order. Pure Node, no extra deps.

import { readFileSync, writeFileSync, statSync, readdirSync } from "node:fs";
import { resolve, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync, crc32 } from "node:zlib";

const here = resolve(fileURLToPath(import.meta.url), "..");
const root = resolve(here, "..");
const dist = join(root, "dist");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const out = join(root, `fluentwith-ext-${pkg.version}.zip`);

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      // Skip Vite's internal `.vite/` directory — it's a dev-time
      // bundle map (.vite/manifest.json) that has nothing to do with
      // the extension's runtime manifest. Reviewers don't reject it,
      // but shipping unused files is sloppy.
      if (name === ".vite") continue;
      out.push(...walk(full));
    }
    else out.push(full);
  }
  return out;
}

function buildZip(filePaths) {
  // ZIP layout:
  //   [Local file header + data] × N
  //   [Central directory header] × N
  //   [End-of-central-directory record]
  // All offsets little-endian.

  const localParts = [];
  const cdParts = [];
  let offset = 0;

  // Sort for determinism (same input → identical zip bytes).
  const sorted = filePaths.slice().sort();

  for (const full of sorted) {
    const data = readFileSync(full);
    const arcRaw = relative(dist, full);
    const arc = sep === "\\" ? arcRaw.split(sep).join("/") : arcRaw;
    const nameBuf = Buffer.from(arc, "utf8");
    const compressed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const sizeUncompressed = data.length;
    const sizeCompressed = compressed.length;

    // Local file header
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed (2.0 = deflate)
    lfh.writeUInt16LE(0, 6);  // flags
    lfh.writeUInt16LE(8, 8);  // method = deflate
    lfh.writeUInt16LE(0, 10); // mtime (DOS) — 0 for determinism
    lfh.writeUInt16LE(0x21, 12); // mdate — 0x0021 = 1980-01-01
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(sizeCompressed, 18);
    lfh.writeUInt32LE(sizeUncompressed, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf, compressed);

    // Central directory header
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);  // version made by
    cdh.writeUInt16LE(20, 6);  // version needed
    cdh.writeUInt16LE(0, 8);   // flags
    cdh.writeUInt16LE(8, 10);  // method
    cdh.writeUInt16LE(0, 12);  // mtime
    cdh.writeUInt16LE(0x21, 14); // mdate
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(sizeCompressed, 20);
    cdh.writeUInt32LE(sizeUncompressed, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);  // extra
    cdh.writeUInt16LE(0, 32);  // comment
    cdh.writeUInt16LE(0, 34);  // disk start
    cdh.writeUInt16LE(0, 36);  // internal attrs
    cdh.writeUInt32LE(0, 38);  // external attrs
    cdh.writeUInt32LE(offset, 42);
    cdParts.push(cdh, nameBuf);

    offset += lfh.length + nameBuf.length + compressed.length;
  }

  const cdStart = offset;
  const cdSize = cdParts.reduce((n, b) => n + b.length, 0);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);                 // disk number
  eocd.writeUInt16LE(0, 6);                 // disk with cd
  eocd.writeUInt16LE(sorted.length, 8);     // entries on this disk
  eocd.writeUInt16LE(sorted.length, 10);    // total entries
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(cdStart, 16);
  eocd.writeUInt16LE(0, 20);                // comment length

  return Buffer.concat([...localParts, ...cdParts, eocd]);
}

const files = walk(dist);
if (files.length === 0) {
  console.error("dist/ is empty — run `npm run build` first.");
  process.exit(1);
}

writeFileSync(out, buildZip(files));
const size = statSync(out).size;
console.log(`wrote ${out} (${(size / 1024).toFixed(1)} KB, ${files.length} files)`);
