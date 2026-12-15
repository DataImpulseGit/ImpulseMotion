/**
 * Packs extension/ into public/mo/mon-chrome.zip, the archive offered by the
 * « Mon Chrome » card. Stored, not compressed, dates fixed: the same folder
 * always gives the same bytes, and a test compares the two
 * (lib/__tests__/mon-chrome-archive.test.ts).
 *
 *   node scripts/build-mon-chrome.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { crc32 } from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SOURCE_DIR = path.join(ROOT, "extension");
export const ARCHIVE = path.join(ROOT, "public", "mo", "mon-chrome.zip");
/** The folder the person gets once the archive is unpacked, the one to choose in chrome://extensions. */
export const FOLDER = "mo-mon-chrome";

export function listFiles(dir = SOURCE_DIR, base = "") {
  return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((e) => (e.isDirectory() ? listFiles(path.join(dir, e.name), `${base}${e.name}/`) : [`${base}${e.name}`]));
}

export function buildArchive() {
  const locals = []; const central = []; let offset = 0;
  const DATE = ((2026 - 1980) << 9) | (1 << 5) | 1; // 2026-01-01, 00:00
  for (const name of listFiles()) {
    const data = fs.readFileSync(path.join(SOURCE_DIR, name));
    const file = Buffer.from(`${FOLDER}/${name}`);
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0); common.writeUInt16LE(0x0800, 2); common.writeUInt16LE(0, 4); common.writeUInt16LE(0, 6); common.writeUInt16LE(DATE, 8);
    common.writeUInt32LE(crc32(data), 10); common.writeUInt32LE(data.length, 14); common.writeUInt32LE(data.length, 18); common.writeUInt16LE(file.length, 22);
    const local = Buffer.concat([Buffer.from("504b0304", "hex"), common, file, data]);
    const tail = Buffer.alloc(14); tail.writeUInt32LE(0o100644 * 0x10000, 6); tail.writeUInt32LE(offset, 10);
    central.push(Buffer.concat([Buffer.from("504b0102", "hex"), Buffer.from([20, 3]), common, tail, file]));
    locals.push(local); offset += local.length;
  }
  const dir = Buffer.concat(central); const end = Buffer.alloc(22);
  end.write("504b0506", 0, "hex"); end.writeUInt16LE(central.length, 8); end.writeUInt16LE(central.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  fs.mkdirSync(path.dirname(ARCHIVE), { recursive: true });
  const zip = buildArchive();
  fs.writeFileSync(ARCHIVE, zip);
  console.log(`${path.relative(ROOT, ARCHIVE)} : ${listFiles().length} fichiers, ${zip.length} octets`);
}
