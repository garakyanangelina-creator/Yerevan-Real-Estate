import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { parseListamPage } from "@/lib/listam-parser";
import { generateTitle, generateDescription } from "@/lib/import-content-generator";
import { translateToAllLocales } from "@/lib/translate";

const ALLOWED_ROLES = new Set(["super_admin", "admin", "employee"]);
const LISTAM_RE = /^https?:\/\/(?:www\.)?list\.am\/item\/(\d+)/;

// Max image dimension (px) and JPEG quality for processed uploads
const IMG_MAX_PX = 1920;
const IMG_QUALITY = 85;

async function fetchAndProcessPhoto(
  url: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sharpFn: (input: Buffer) => any
): Promise<Buffer | null> {
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return null;

    const raw = Buffer.from(await res.arrayBuffer());

    const processed: Buffer = await sharpFn(raw)
      .resize({ width: IMG_MAX_PX, height: IMG_MAX_PX, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: IMG_QUALITY })
      .toBuffer();

    return processed;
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
  const url = `${supabaseUrl}/storage/v1/object/listings/${filename}`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${serviceKey}`,
        "Content-Type": "image/jpeg",
      },
      body: buf as unknown as BodyInit,
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return null;
    return `${supabaseUrl}/storage/v1/object/public/listings/${filename}`;
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  // ── Auth ──────────────────────────────────────────────────────────────────
  const session = await getSession();
  if (!session || !ALLOWED_ROLES.has(session.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // ── Input ─────────────────────────────────────────────────────────────────
  const body = await request.json().catch(() => null);
  const rawUrl: string = typeof body?.url === "string" ? body.url.trim() : "";

  if (!rawUrl || !LISTAM_RE.test(rawUrl)) {
    return NextResponse.json(
      { error: "URL must be a list.am/item/{id} link" },
      { status: 400 }
    );
  }

  const sourceUrl = rawUrl.replace(/^http:/, "https:").split("?")[0];
  const listamId = LISTAM_RE.exec(sourceUrl)![1];

  const supabaseUrl = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  if (!supabaseUrl || !serviceKey) {
    return NextResponse.json(
      { error: "Supabase environment variables not configured" },
      { status: 500 }
    );
  }

  // ── Duplicate check ───────────────────────────────────────────────────────
  const { prisma } = await import("@/lib/prisma");

  const existing = await (prisma.dbProperty as any).findFirst({
    where: { amenities: { string_contains: sourceUrl } },
    select: { id: true, listingCode: true, title: true },
  });

  if (existing) {
    return NextResponse.json(
      {
        error: "duplicate",
        message: "This List.am listing has already been imported",
        existing: { id: existing.id, listingCode: existing.listingCode, title: existing.title },
      },
      { status: 409 }
    );
  }

  // ── Fetch List.am page ────────────────────────────────────────────────────
  let html: string;
  try {
    const res = await fetch(sourceUrl, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept-Language": "hy,ru;q=0.9,en;q=0.8",
        Accept: "text/html,application/xhtml+xml",
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      return NextResponse.json({ error: `List.am returned HTTP ${res.status}` }, { status: 502 });
    }
    html = await res.text();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "fetch failed";
    return NextResponse.json({ error: `Could not fetch List.am page: ${msg}` }, { status: 502 });
  }

  if (!html.includes("list.am") || !html.includes(listamId)) {
    return NextResponse.json(
      { error: "Response does not look like a List.am listing page" },
      { status: 502 }
    );
  }

  // ── Parse ─────────────────────────────────────────────────────────────────
  const parsed = parseListamPage(html, sourceUrl);

  // ── Generate EN content ───────────────────────────────────────────────────
  const enTitle = generateTitle(parsed);
  const enDescription = generateDescription(parsed);

  // ── Translate EN → RU/HY ─────────────────────────────────────────────────
  let titleTranslations = { en: enTitle, ru: null as string | null, hy: null as string | null };
  let descTranslations = { en: enDescription, ru: null as string | null, hy: null as string | null };

  try {
    const [titleT, descT] = await Promise.all([
      translateToAllLocales(enTitle, "en"),
      translateToAllLocales(enDescription.slice(0, 800), "en"),
    ]);
    titleTranslations = { en: enTitle, ru: titleT.ru, hy: titleT.hy };
    descTranslations = { en: enDescription, ru: descT.ru, hy: descT.hy };
  } catch {
    // Translations are non-critical — continue with EN only
  }

  // ── Process and upload photos ─────────────────────────────────────────────
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let sharpFn: ((input: Buffer) => any) | null = null;
  try {
    const sharpModule = await import("sharp");
    // sharp exports a function as default; handle both CJS and ESM wrapping
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const sharpDefault = (sharpModule as any).default ?? sharpModule;
    if (typeof sharpDefault === "function") sharpFn = sharpDefault;
  } catch {
    // sharp unavailable — photos skipped
  }

  const uploadedUrls: string[] = [];
  const sourcePhotoUrls: string[] = parsed.photos.map((p) => p.url);

  if (sharpFn && parsed.photos.length > 0) {
    for (const photo of parsed.photos) {
      const buf = await fetchAndProcessPhoto(photo.url, sharpFn);
      if (!buf) continue;

      const filename = `listam-${listamId}-${photo.index}-${Date.now()}.jpg`;
      const publicUrl = await uploadToSupabase(buf, filename, supabaseUrl, serviceKey);
      if (publicUrl) uploadedUrls.push(publicUrl);
    }
  }

  // ── Build amenities JSON ──────────────────────────────────────────────────
  const amenitiesObj: Record<string, unknown> = {
    sourceUrl,
    // Owner contact — always empty; must be filled manually
    ownerPhone: "",
    ownerName: "",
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

  // ── Create listing in DB ──────────────────────────────────────────────────
  const listingImages = uploadedUrls.length > 0
    ? JSON.stringify(uploadedUrls)
    : JSON.stringify([]);

  // Auto-increment listingCode (same logic as existing routes, floor 500)
  const { _max } = await (prisma.dbProperty as any).aggregate({ _max: { listingCode: true } });
  const newCode = Math.max(500, (_max.listingCode ?? 499) + 1);

  const listing = await (prisma.dbProperty as any).create({
    data: {
      listingCode: newCode,
      title: enTitle,
      titleEn: titleTranslations.en,
      titleRu: titleTranslations.ru ?? undefined,
      titleHy: titleTranslations.hy ?? undefined,
      description: enDescription,
      descriptionEn: descTranslations.en,
      descriptionRu: descTranslations.ru ?? undefined,
      descriptionHy: descTranslations.hy ?? undefined,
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
      images: listingImages,
      amenities: JSON.stringify(amenitiesObj),
      isPublished: false,          // always draft — user reviews before publishing
      status: "active",
      createdById: session.userId,
    },
    select: {
      id: true,
      listingCode: true,
      title: true,
      district: true,
      purpose: true,
    },
  });

  return NextResponse.json({
    ok: true,
    listingId: listing.id,
    listingCode: listing.listingCode,
    title: listing.title,
    photosUploaded: uploadedUrls.length,
    photosFailed: parsed.photos.length - uploadedUrls.length,
    warnings: parsed.warnings,
    adminUrl: `/en/admin/listing/${listing.id}`,
  });
}
