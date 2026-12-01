import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { parseListamPage } from "@/lib/listam-parser";

const ALLOWED_ROLES = new Set(["super_admin", "admin", "employee"]);

// List.am item URL pattern
const LISTAM_RE = /^https?:\/\/(?:www\.)?list\.am\/item\/(\d+)/;

export async function POST(request: Request) {
  // ── Auth ──────────────────────────────────────────────────────────────────
  const session = await getSession();
  if (!session || !ALLOWED_ROLES.has(session.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // ── Input validation ──────────────────────────────────────────────────────
  const body = await request.json().catch(() => null);
  const rawUrl: string = typeof body?.url === "string" ? body.url.trim() : "";

  if (!rawUrl) {
    return NextResponse.json({ error: "Missing url" }, { status: 400 });
  }

  if (!LISTAM_RE.test(rawUrl)) {
    return NextResponse.json(
      { error: "URL must be a list.am/item/{id} link" },
      { status: 400 }
    );
  }

  // Normalise URL — strip tracking params, enforce HTTPS
  const sourceUrl = rawUrl.replace(/^http:/, "https:").split("?")[0];
  const listamId = LISTAM_RE.exec(sourceUrl)![1];

  // ── Duplicate check ───────────────────────────────────────────────────────
  // sourceUrl is stored in amenities JSON: amenities::jsonb @> '{"sourceUrl":"..."}'
  try {
    const { prisma } = await import("@/lib/prisma");
    const existing = await (prisma.dbProperty as any).findFirst({
      where: {
        amenities: {
          string_contains: sourceUrl,
        },
      },
      select: { id: true, listingCode: true, title: true },
    });

    if (existing) {
      return NextResponse.json(
        {
          error: "duplicate",
          message: "This List.am listing has already been imported",
          existing: {
            id: existing.id,
            listingCode: existing.listingCode,
            title: existing.title,
          },
        },
        { status: 409 }
      );
    }
  } catch {
    // DB check failure is non-fatal — proceed with import
  }

  // ── Fetch List.am page ────────────────────────────────────────────────────
  let html: string;
  try {
    const res = await fetch(sourceUrl, {
      headers: {
        // Polite browser-like user agent
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept-Language": "hy,ru;q=0.9,en;q=0.8",
        Accept: "text/html,application/xhtml+xml",
      },
      // 15s timeout
      signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) {
      return NextResponse.json(
        { error: `List.am returned HTTP ${res.status}` },
        { status: 502 }
      );
    }

    html = await res.text();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "fetch failed";
    return NextResponse.json(
      { error: `Could not fetch List.am page: ${msg}` },
      { status: 502 }
    );
  }

  // Sanity check: make sure we got a property page
  if (!html.includes("list.am") || !html.includes(listamId)) {
    return NextResponse.json(
      { error: "Response does not look like a List.am listing page" },
      { status: 502 }
    );
  }

  // ── Parse ─────────────────────────────────────────────────────────────────
  const parsed = parseListamPage(html, sourceUrl);

  // ── Return structured result ──────────────────────────────────────────────
  return NextResponse.json({
    ok: true,
    data: parsed,
    // Convenience: pre-build the amenities object ready for the DB
    suggestedAmenities: {
      parking: parsed.parking,
      balcony: parsed.balcony,
      furniture: parsed.furniture,
      elevator: parsed.elevator,
      ac: parsed.ac,
      heating: parsed.heating,
      ceilingHeight: parsed.ceilingHeight ? String(parsed.ceilingHeight) : undefined,
      buildingType: parsed.newConstruction ? "newBuilding" : parsed.buildingTypeRaw ?? undefined,
      rooms: parsed.bedrooms ?? undefined,
      street: parsed.streetRaw ?? undefined,
      buildingNumber: parsed.buildingNumber ?? undefined,
      views: parsed.views.length > 0 ? parsed.views : undefined,
      appliances: parsed.appliances.length > 0 ? parsed.appliances : undefined,
      sourceUrl: parsed.sourceUrl,
      // Owner contact — empty; filled manually or via future authenticated scrape
      ownerPhone: "",
      ownerName: "",
    },
  });
}
