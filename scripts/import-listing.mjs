#!/usr/bin/env node
/**
 * Local helper: imports a List.am listing via the production webhook.
 *
 * Usage:  node scripts/import-listing.mjs <list.am URL>
 *
 * Reads IMPORT_WEBHOOK_SECRET and IMPORT_SITE_URL from .env.local.
 * The secret is never printed, logged, or returned in the output.
 */

import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");

// ── Parse .env.local ──────────────────────────────────────────────────────────
function parseEnvFile(filepath) {
  try {
    const lines = readFileSync(filepath, "utf8").split("\n");
    const env = {};
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      // Strip surrounding quotes
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      env[key] = val;
    }
    return env;
  } catch {
    return {};
  }
}

const env = parseEnvFile(resolve(ROOT, ".env.local"));

const secret = env.IMPORT_WEBHOOK_SECRET;
const siteUrl = (env.IMPORT_SITE_URL ?? "").replace(/\/$/, "");

if (!secret) {
  console.error("Error: IMPORT_WEBHOOK_SECRET not found in .env.local");
  console.error("Add it: IMPORT_WEBHOOK_SECRET=<your-secret>");
  process.exit(1);
}

if (!siteUrl) {
  console.error("Error: IMPORT_SITE_URL not found in .env.local");
  console.error("Add it: IMPORT_SITE_URL=https://yerevanreal.com");
  process.exit(1);
}

// ── Validate input URL ────────────────────────────────────────────────────────
const listamUrl = process.argv[2];
const LISTAM_RE = /^https?:\/\/(?:www\.)?list\.am\/item\/\d+/;

if (!listamUrl || !LISTAM_RE.test(listamUrl)) {
  console.error("Usage: node scripts/import-listing.mjs <list.am URL>");
  console.error("Example: node scripts/import-listing.mjs https://www.list.am/item/995304523");
  process.exit(1);
}

// ── Send request ──────────────────────────────────────────────────────────────
const endpoint = `${siteUrl}/api/import/webhook`;
console.log(`\nImporting: ${listamUrl}`);
console.log(`Endpoint:  ${endpoint}\n`);

let res;
try {
  res = await fetch(endpoint, {
    method: "POST",
    headers: {
      // Secret read from env, used in header, never printed
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ url: listamUrl }),
    signal: AbortSignal.timeout(120_000), // 2 min — photos take time
  });
} catch (err) {
  console.error(`Network error: ${err.message}`);
  process.exit(1);
}

let data;
try {
  data = await res.json();
} catch {
  console.error(`Server returned non-JSON response (HTTP ${res.status})`);
  process.exit(1);
}

// ── Print result (no secret in output) ───────────────────────────────────────
if (res.status === 429) {
  console.error("Rate limit exceeded — try again later.");
  process.exit(1);
}

if (res.status === 401) {
  console.error(`Authentication failed — server env var length: ${data._dbg ?? "unknown"}. Check IMPORT_WEBHOOK_SECRET in .env.local and Vercel.`);
  process.exit(1);
}

if (data.duplicate) {
  console.log("⚠  Already imported:");
  console.log(`   Title:     ${data.title}`);
  console.log(`   Listing:   #${data.listingCode}`);
  console.log(`   Admin URL: ${siteUrl}/en/admin/listing/${data.listingId}`);
  process.exit(0);
}

if (!data.ok) {
  console.error(`Import failed: ${data.error ?? "unknown error"}`);
  process.exit(1);
}

console.log("✓  Import complete (draft — not published)");
console.log(`   Title:          ${data.title}`);
console.log(`   Listing code:   #${data.listingCode}`);
console.log(`   Photos:         ${data.photosUploaded} uploaded, ${data.photosFailed} failed`);
console.log(`   Admin URL:      ${siteUrl}/en/admin/listing/${data.listingId}`);

if (data.warnings?.length > 0) {
  console.log("\n   Fields needing manual review:");
  for (const w of data.warnings) console.log(`     · ${w}`);
}
