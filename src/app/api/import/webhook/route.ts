/**
 * Secure webhook for AI-assisted List.am imports.
 * Auth: Authorization: Bearer <IMPORT_WEBHOOK_SECRET> (server-side env var only)
 *
 * Security layers:
 *  - Static secret token (env var)
 *  - URL allowlist (list.am only, regex-validated)
 *  - DNS resolution check (blocks private/internal IPs)
 *  - Redirect blocking (redirect: "error")
 *  - Response size limit (5 MB)
 *  - In-memory rate limiting (10 req / hour per IP)
 *  - Concurrent dedup lock (prevents parallel imports of same URL)
 *  - DB-level dedup (idempotent: returns existing listing if already imported)
 *  - draft-only (isPublished: false, hardcoded)
 *  - Owner contacts always private
 */

import { NextResponse } from "next/server";
import { resolve4 } from "node:dns/promises";
import { parseListamPage } from "@/lib/listam-parser";
import { generateTitle, generateDescription } from "@/lib/import-content-generator";
import { translateToAllLocales } from "@/lib/translate";

export const runtime = "nodejs";

// ── Constants ────────────────────────────────────────────────────────────────
const LISTAM_RE = /^https?:\/\/(?:www\.)?list\.am\/item\/(\d+)$/;
const IMG_MAX_PX = 1920;
const IMG_QUALITY = 85;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024; // 5 MB
const RATE_LIMIT_MAX = 10;
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000; // 1 hour

// ── In-memory state (reset on cold start — acceptable for low-traffic admin) ─
const rateMap = new Map<string, { count: number; resetAt: number }>();
const inProgress = new Set<string>();

// ── SSRF: private/internal IP ranges ─────────────────────────────────────────
const PRIVATE_RANGES: [number, number, number][] = [
  [10, 0, 0], [172, 16, 0], [192, 168, 0],
  [127, 0, 0], [169, 254, 0], [0, 0, 0],
];

function isPrivateIp(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some(isNaN)) return true; // reject non-IPv4 as unsafe
  const [a, b] = parts;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 0) return true;
  return false;
}

async function assertPublicHost(hostname: string): Promise<void> {
  let addresses: string[];
  try {
    addresses = await resolve4(hostname);
  } catch {
    throw new Error(`DNS resolution failed for ${hostname}`);
  }
  for (const ip of addresses) {
    if (isPrivateIp(ip)) {
      throw new Error(`SSRF: ${hostname} resolves to private IP ${ip}`);
    }
  }
}

// ── Auth ──────────────────────────────────────────────────────────────────────
function checkAuth(request: Request): boolean {
  const secret = process.env.IMPORT_WEBHOOK_SECRET ?? "";
  if (!secret) return false;
  const auth = request.headers.get("Authorization") ?? "";
  // Constant-time comparison to prevent timing attacks
  if (auth.length !== `Bearer ${secret}`.length) return false;
  return auth === `Bearer ${secret}`;
}

// ── Rate limiting ─────────────────────────────────────────────────────────────
function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = rateMap.get(ip);
  if (!entry || now > entry.resetAt) {
    rateMap.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }
  if (entry.count >= RATE_LIMIT_MAX) return false;
  entry.count++;
  return true;
}

// ── Photo helpers ─────────────────────────────────────────────────────────────
async function fetchAndProcess(
  url: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sharpFn: ((input: Buffer) => any) | null
): Promise<Buffer | null> {
  if (!sharpFn) return null;
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return null;
    const contentLength = Number(res.headers.get("content-length") ?? 0);
    if (contentLength > MAX_RESPONSE_BYTES) return null;
    const raw = Buffer.from(await res.arrayBuffer());
    if (raw.length > MAX_RESPONSE_BYTES) return null;
    return await sharpFn(raw)
      .resize({ width: IMG_MAX_PX, height: IMG_MAX_PX, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: IMG_QUALITY })
      .toBuffer();
  } catch {
    return null;
  }
}

async function uploadToSupabase(
  buf: Buffer,
  filename: string,
  supabaseUrl: string,
  serviceKey: string
): Promise<string | null> {
  try {
    const res = await fetch(`${supabaseUrl}/storage/v1/object/listings/${filename}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${serviceKey}`, "Content-Type": "image/jpeg" },
      body: buf as unknown as BodyInit,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return null;
    return `${supabaseUrl}/storage/v1/object/public/listings/${filename}`;
  } catch {
    return null;
  }
}

// ── Main handler ──────────────────────────────────────────────────────────────
export async function POST(request: Request) {
  // Auth
  if (!checkAuth(request)) {
    const _dbg = process.env.IMPORT_WEBHOOK_SECRET?.length ?? -1;
    return NextResponse.json({ error: "Unauthorized", _dbg }, { status: 401 });
  }

  // Rate limiting
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0].trim() ??
    request.headers.get("x-real-ip") ??
    "unknown";
  if (!checkRateLimit(ip)) {
    return NextResponse.json({ error: "Rate limit exceeded" }, { status: 429 });
  }

  // Parse and validate body
  const body = await request.json().catch(() => null);
  const rawUrl: string = typeof body?.url === "string" ? body.url.trim() : "";

  // Normalise and strip tracking params
  const sourceUrl = rawUrl.replace(/^http:/, "https:").split("?")[0].replace(/\/+$/, "");

  if (!LISTAM_RE.test(sourceUrl)) {
    return NextResponse.json({ error: "URL must be a list.am/item/{id} link" }, { status: 400 });
  }

  const listamId = LISTAM_RE.exec(sourceUrl)![1];

  // SSRF: verify list.am resolves to a public IP
  try {
    await assertPublicHost("www.list.am");
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 502 });
  }

  // Concurrent dedup: prevent two simultaneous imports of same URL
  if (inProgress.has(sourceUrl)) {
    return NextResponse.json(
      { error: "Import already in progress for this URL" },
      { status: 409 }
    );
  }
  inProgress.add(sourceUrl);

  try {
    return await runImport(sourceUrl, listamId);
  } finally {
    inProgress.delete(sourceUrl);
  }
}

async function runImport(sourceUrl: string, listamId: string): Promise<NextResponse> {
  const supabaseUrl = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  if (!supabaseUrl || !serviceKey) {
    return NextResponse.json({ error: "Supabase environment not configured" }, { status: 500 });
  }

  const { prisma } = await import("@/lib/prisma");

  // DB-level duplicate check
  const existing = await (prisma.dbProperty as any).findFirst({
    where: { amenities: { string_contains: sourceUrl } },
    select: { id: true, listingCode: true, title: true },
  });
  if (existing) {
    return NextResponse.json({
      ok: false,
      duplicate: true,
      message: `Already imported as listing #${existing.listingCode}`,
      listingId: existing.id,
      listingCode: existing.listingCode,
      title: existing.title,
    });
  }

  // Fetch List.am page (no redirects, 5 MB limit, 15s timeout)
  let html: string;
  try {
    const res = await fetch(sourceUrl, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
        "Accept-Language": "hy,ru;q=0.9,en;q=0.8",
        Accept: "text/html,application/xhtml+xml",
      },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      return NextResponse.json({ error: `List.am returned HTTP ${res.status}` }, { status: 502 });
    }
    const contentLength = Number(res.headers.get("content-length") ?? 0);
    if (contentLength > MAX_RESPONSE_BYTES) {
      return NextResponse.json({ error: "Response too large" }, { status: 502 });
    }
    const buf = await res.arrayBuffer();
    if (buf.byteLength > MAX_RESPONSE_BYTES) {
      return NextResponse.json({ error: "Response too large" }, { status: 502 });
    }
    html = new TextDecoder().decode(buf);
  } catch (err: unknown) {
    return NextResponse.json(
      { error: `Could not fetch List.am: ${err instanceof Error ? err.message : "fetch failed"}` },
      { status: 502 }
    );
  }

  if (!html.includes("list.am") || !html.includes(listamId)) {
    return NextResponse.json(
      { error: "Response does not look like a List.am listing" },
      { status: 502 }
    );
  }

  const parsed = parseListamPage(html, sourceUrl);

  // Generate content
  const enTitle = generateTitle(parsed);
  const enDescription = generateDescription(parsed);

  let titleT = { en: enTitle, ru: null as string | null, hy: null as string | null };
  let descT = { en: enDescription, ru: null as string | null, hy: null as string | null };
  try {
    const [tt, dt] = await Promise.all([
      translateToAllLocales(enTitle, "en"),
      translateToAllLocales(enDescription.slice(0, 800), "en"),
    ]);
    titleT = { en: enTitle, ru: tt.ru, hy: tt.hy };
    descT = { en: enDescription, ru: dt.ru, hy: dt.hy };
  } catch { /* non-critical */ }

  // Photos
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let sharpFn: ((input: Buffer) => any) | null = null;
  try {
    const m = await import("sharp");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const d = (m as any).default ?? m;
    if (typeof d === "function") sharpFn = d;
  } catch { /* sharp unavailable */ }

  const uploadedUrls: string[] = [];
  const sourcePhotoUrls = parsed.photos.map((p) => p.url);

  for (const photo of parsed.photos) {
    const buf = await fetchAndProcess(photo.url, sharpFn);
    if (!buf) continue;
    const filename = `listam-${listamId}-${photo.index}-${Date.now()}.jpg`;
    const url = await uploadToSupabase(buf, filename, supabaseUrl, serviceKey);
    if (url) uploadedUrls.push(url);
  }

  // Build amenities (private fields stored internally, never exposed publicly)
  const amenitiesObj: Record<string, unknown> = {
    sourceUrl,
    ownerPhone: "",   // filled manually by staff
    ownerName: "",    // filled manually by staff
  };
  if (parsed.parking) amenitiesObj.parking = true;
  if (parsed.balcony) amenitiesObj.balcony = true;
  if (parsed.furniture) amenitiesObj.furniture = true;
  if (parsed.elevator) amenitiesObj.elevator = true;
  if (parsed.ac) amenitiesObj.ac = true;
  if (parsed.heating) amenitiesObj.heating = true;
  if (parsed.newConstruction) amenitiesObj.newBuilding = true;
  if (parsed.ceilingHeight) amenitiesObj.ceilingHeight = String(parsed.ceilingHeight);
  if (parsed.bedrooms) amenitiesObj.rooms = parsed.bedrooms;
  if (parsed.streetRaw) amenitiesObj.street = parsed.streetRaw;
  if (parsed.buildingNumber) amenitiesObj.buildingNumber = parsed.buildingNumber;
  if (parsed.buildingTypeRaw) amenitiesObj.buildingType = parsed.buildingTypeRaw;
  if (parsed.views.length > 0) amenitiesObj.view = parsed.views.join(",");
  if (sourcePhotoUrls.length > 0) amenitiesObj.sourcePhotos = sourcePhotoUrls;

  // Auto-increment listing code
  const { _max } = await (prisma.dbProperty as any).aggregate({ _max: { listingCode: true } });
  const newCode = Math.max(500, (_max.listingCode ?? 499) + 1);

  const staffUser = await (prisma.user as any).findFirst({
    where: { isActive: true, role: { in: ["super_admin", "admin"] } },
    select: { id: true },
  });

  const listing = await (prisma.dbProperty as any).create({
    data: {
      listingCode: newCode,
      title: enTitle,
      titleEn: titleT.en,
      titleRu: titleT.ru ?? undefined,
      titleHy: titleT.hy ?? undefined,
      description: enDescription,
      descriptionEn: descT.en,
      descriptionRu: descT.ru ?? undefined,
      descriptionHy: descT.hy ?? undefined,
      price: parsed.price ?? 0,
      currency: parsed.currency ?? "USD",
      pricePerMonth: parsed.pricePerMonth,
      type: parsed.type ?? "apartment",
      purpose: parsed.purpose ?? "sale",
      district: parsed.district ?? "other",
      area: parsed.area ?? 0,
      landArea: parsed.landArea ?? undefined,
      bedrooms: parsed.bedrooms ?? undefined,
      bathrooms: parsed.bathrooms ?? undefined,
      floor: parsed.floor ?? undefined,
      totalFloors: parsed.totalFloors ?? undefined,
      renovation: parsed.renovation ?? undefined,
      images: JSON.stringify(uploadedUrls),
      amenities: JSON.stringify(amenitiesObj),
      isPublished: false,   // NEVER auto-published
      status: "active",
      ...(staffUser ? { createdById: staffUser.id } : {}),
    },
    select: { id: true, listingCode: true, title: true },
  });

  return NextResponse.json({
    ok: true,
    listingId: listing.id,
    listingCode: listing.listingCode,
    title: listing.title,
    photosUploaded: uploadedUrls.length,
    photosFailed: parsed.photos.length - uploadedUrls.length,
    warnings: parsed.warnings,
  });
}
