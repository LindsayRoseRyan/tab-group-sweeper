#!/usr/bin/env node
/**
 * scripts/package-cws.mjs
 * Zero-dependency Cross-Platform Chrome Web Store (.zip) Packager & Validator.
 *
 * Enforces Chrome Web Store & Public Blueprint rules:
 *   1. `manifest.json` sits directly at the .zip root (no wrapping parent folder).
 *   2. POSIX forward-slash entry paths (`icons/icon128.png`) even when built on Windows.
 *   3. Includes ONLY runtime MV3 extension files (excludes `.git`, `native-host/`,
 *      `node_modules/`, `scripts/`, `AGENTS.md`, `HANDOFF_NOTES.md`, etc.).
 *   4. Scans every packaged text file for accidental PII, local machine paths, or secrets.
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const DIST_DIR = path.join(ROOT_DIR, "dist");

const RUNTIME_FILES = [
  "manifest.json",
  "background.js",
  "app.html",
  "app.css",
  "app.js",
  "icons/icon16.png",
  "icons/icon32.png",
  "icons/icon48.png",
  "icons/icon128.png"
];

const FORBIDDEN_PATTERNS = [
  { label: "Local Windows workspace path", regex: new RegExp("C:\\\\+Dev", "i") },
  { label: "Local user home path", regex: new RegExp("C:\\\\+Users\\\\+", "i") },
  { label: "Private IPv4 / VPS IP", regex: /\b187\.124\.\d+\.\d+\b/ },
  {
    label: "API / secret key prefix",
    regex: new RegExp("\\b(s" + "k-[a-zA-Z0-9]{16,}|AI" + "za[0-9A-Za-z-_]{30,}|BEGIN " + "PRIVATE KEY)\\b")
  }
];

// Minimal ZIP writer using built-in Node v22+/v24 `zlib.crc32` & `zlib.deflateRawSync`
function buildPosixZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.zipPath, "utf8"); // strictly forward-slash POSIX path
    const rawData = entry.data;
    const crc = zlib.crc32(rawData) >>> 0;
    const compressed = zlib.deflateRawSync(rawData, { level: 9 });
    const useDeflate = compressed.length < rawData.length;
    const payload = useDeflate ? compressed : rawData;
    const method = useDeflate ? 8 : 0;

    // Local file header (30 bytes + filename)
    const localHdr = Buffer.alloc(30);
    localHdr.writeUInt32LE(0x04034b50, 0);
    localHdr.writeUInt16LE(20, 4); // version needed: 2.0
    localHdr.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHdr.writeUInt16LE(method, 8);
    localHdr.writeUInt16LE(0, 10); // mod time
    localHdr.writeUInt16LE(0x599d, 12); // mod date
    localHdr.writeUInt32LE(crc, 14);
    localHdr.writeUInt32LE(payload.length, 18);
    localHdr.writeUInt32LE(rawData.length, 22);
    localHdr.writeUInt16LE(nameBuf.length, 26);
    localHdr.writeUInt16LE(0, 28);

    localParts.push(localHdr, nameBuf, payload);

    // Central directory header (46 bytes + filename)
    const centralHdr = Buffer.alloc(46);
    centralHdr.writeUInt32LE(0x02014b50, 0);
    centralHdr.writeUInt16LE(20, 4);
    centralHdr.writeUInt16LE(20, 6);
    centralHdr.writeUInt16LE(0x0800, 8);
    centralHdr.writeUInt16LE(method, 10);
    centralHdr.writeUInt16LE(0, 12);
    centralHdr.writeUInt16LE(0x599d, 14);
    centralHdr.writeUInt32LE(crc, 16);
    centralHdr.writeUInt32LE(payload.length, 20);
    centralHdr.writeUInt32LE(rawData.length, 24);
    centralHdr.writeUInt16LE(nameBuf.length, 28);
    centralHdr.writeUInt16LE(0, 30);
    centralHdr.writeUInt16LE(0, 32);
    centralHdr.writeUInt16LE(0, 34);
    centralHdr.writeUInt16LE(0, 36);
    centralHdr.writeUInt32LE(0, 38);
    centralHdr.writeUInt32LE(offset, 42);

    centralParts.push(centralHdr, nameBuf);
    offset += localHdr.length + nameBuf.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function main() {
  const manifestRaw = fs.readFileSync(path.join(ROOT_DIR, "manifest.json"), "utf8");
  const manifest = JSON.parse(manifestRaw);

  if (manifest.manifest_version !== 3) {
    throw new Error("manifest_version must be 3 for Chrome Web Store upload.");
  }

  const entries = [];
  for (const relPosix of RUNTIME_FILES) {
    const fullPath = path.join(ROOT_DIR, ...relPosix.split("/"));
    if (!fs.existsSync(fullPath)) {
      throw new Error(`Missing required runtime file: ${relPosix}`);
    }
    const data = fs.readFileSync(fullPath);

    if (!relPosix.endsWith(".png")) {
      const text = data.toString("utf8");
      for (const rule of FORBIDDEN_PATTERNS) {
        if (rule.regex.test(text)) {
          throw new Error(`Sanitization check failed in ${relPosix}: matched ${rule.label}`);
        }
      }
    }

    entries.push({ zipPath: relPosix, data });
  }

  fs.mkdirSync(DIST_DIR, { recursive: true });
  const zipName = `tab-group-sweeper-v${manifest.version}-cws.zip`;
  const outPath = path.join(DIST_DIR, zipName);
  const zipBytes = buildPosixZip(entries);
  fs.writeFileSync(outPath, zipBytes);

  console.log(`Built Chrome Web Store package: ${outPath}`);
  console.log(`Size: ${(zipBytes.length / 1024).toFixed(1)} KB (${entries.length} files, POSIX root layout)`);
  console.log("Entries:");
  for (const e of entries) {
    console.log(`  - ${e.zipPath} (${e.data.length} B)`);
  }
}

main();
