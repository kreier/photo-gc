"use strict";

/**
 * Resumable 64-bit dHash generator for photo-gc (ADR-0011).
 *
 * Reads existing private WebP thumbnails (`thumbs/{sha256}.webp`) from Cloud
 * Storage (zero full-res Google Drive downloads!) using `sharp`, computes a
 * crisp 64-bit horizontal difference hash (9x8 grayscale), and appends JSONL:
 *   {"sha256":"...","dhashHex":"..."}
 *
 * Usage:
 *   GOOGLE_APPLICATION_CREDENTIALS=./service-account.json \
 *     node functions/compute_dhash.js --out ./dhash.jsonl [--limit 0] [--concurrency 16]
 */

const fs = require("fs");
const path = require("path");
const readline = require("readline");
const admin = require("firebase-admin");
const sharp = require("sharp");

const DEFAULT_BUCKET = process.env.STORAGE_BUCKET || "photo-gc.firebasestorage.app";
const DEFAULT_PROJECT = process.env.GOOGLE_CLOUD_PROJECT || "photo-gc";
const THUMB_RE = /^thumbs\/([a-f0-9]{64})\.webp$/i;

function parseArgs(argv) {
  const opts = { out: "dhash.jsonl", limit: 0, concurrency: 16, bucket: DEFAULT_BUCKET };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") opts.out = String(argv[++i]);
    else if (argv[i] === "--limit") opts.limit = Math.max(0, Number(argv[++i]) || 0);
    else if (argv[i] === "--concurrency") opts.concurrency = Math.max(1, Number(argv[++i]) || 16);
    else if (argv[i] === "--bucket") opts.bucket = String(argv[++i] || DEFAULT_BUCKET);
  }
  return opts;
}

/**
 * Compute a 64-bit horizontal dHash (9x8 grayscale) returned as 16 lowercase hex chars.
 */
async function computeDhashHex(buffer) {
  const raw = await sharp(buffer)
    .grayscale()
    .resize(9, 8, { fit: "fill" })
    .raw()
    .toBuffer();
  let hi = 0;
  let lo = 0;
  let bitIdx = 0;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const left = raw[y * 9 + x];
      const right = raw[y * 9 + x + 1];
      const bit = left > right ? 1 : 0;
      if (bitIdx < 32) {
        hi = ((hi << 1) | bit) >>> 0;
      } else {
        lo = ((lo << 1) | bit) >>> 0;
      }
      bitIdx += 1;
    }
  }
  return hi.toString(16).padStart(8, "0") + lo.toString(16).padStart(8, "0");
}

async function loadExistingDone(outPath) {
  const done = new Set();
  if (!fs.existsSync(outPath)) return done;
  const rl = readline.createInterface({ input: fs.createReadStream(outPath), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line);
      if (obj && obj.sha256) done.add(String(obj.sha256).toLowerCase());
    } catch (_e) {}
  }
  return done;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const outPath = path.resolve(opts.out);
  const done = await loadExistingDone(outPath);
  console.log(`compute_dhash starting (resumed ${done.size} hashes -> ${outPath})`);

  admin.initializeApp({ projectId: DEFAULT_PROJECT, storageBucket: opts.bucket });
  const bucket = admin.storage().bucket(opts.bucket);

  const [files] = await bucket.getFiles({ prefix: "thumbs/" });
  const todo = [];
  for (const f of files) {
    const m = String(f.name || "").match(THUMB_RE);
    if (!m) continue;
    const sha = m[1].toLowerCase();
    if (done.has(sha)) continue;
    todo.push({ file: f, sha });
    if (opts.limit > 0 && todo.length >= opts.limit) break;
  }
  console.log(`Found ${files.length} thumbnails in bucket; ${todo.length} remaining to hash.`);

  const stream = fs.createWriteStream(outPath, { flags: "a" });
  let idx = 0;
  let hashed = 0;
  let errors = 0;
  const started = Date.now();

  const worker = async () => {
    for (;;) {
      const my = idx++;
      if (my >= todo.length) break;
      const job = todo[my];
      try {
        const [buf] = await job.file.download();
        const dhashHex = await computeDhashHex(buf);
        stream.write(JSON.stringify({ sha256: job.sha, dhashHex }) + "\n");
        hashed += 1;
      } catch (_err) {
        errors += 1;
      }
      if ((hashed + errors) % 500 === 0) {
        const secs = ((Date.now() - started) / 1000).toFixed(1);
        console.log(`Progress: ${hashed + errors}/${todo.length} (hashed=${hashed}, errors=${errors}, ${secs}s)`);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(opts.concurrency, Math.max(1, todo.length)) }, worker));
  stream.end();
  console.log(`Done! Hashed ${hashed} thumbnails (${errors} errors) in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { computeDhashHex };
