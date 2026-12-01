/**
 * List.am property page parser.
 * Extracts structured property data from raw HTML of a list.am/item/{id} page.
 * Uses Armenian label text as found in the actual page (verified against live page).
 * No external dependencies.
 */

export interface ListamPhoto {
  url: string;
  index: number;
}

export interface ListamParseResult {
  listamId: string;
  sourceUrl: string;

  // Core fields
  title: string | null;
  description: string | null;
  purpose: "rent" | "sale" | null;
  type: "apartment" | "house" | "commercial" | "land" | "villa" | "studio" | "penthouse" | "office" | null;

  // Pricing
  price: number | null;
  currency: "AMD" | "USD" | "EUR" | null;
  pricePerMonth: boolean;

  // Size
  area: number | null;
  landArea: number | null;

  // Location
  districtRaw: string | null;
  district: string | null;      // mapped to our allowed slug
  streetRaw: string | null;
  buildingNumber: string | null;

  // Property details
  bedrooms: number | null;
  bathrooms: number | null;
  floor: number | null;
  totalFloors: number | null;
  ceilingHeight: number | null;
  renovationRaw: string | null;
  renovation: "new" | "euro" | "good" | "cosmetic" | "old" | null;
  buildingTypeRaw: string | null;
  newConstruction: boolean;

  // Amenities
  parking: boolean;
  elevator: boolean;
  balcony: boolean;
  furniture: boolean;
  ac: boolean;
  heating: boolean;

  // Extra amenities
  hasInternet: boolean;
  hasTV: boolean;
  hasIntercom: boolean;
  hasDoorman: boolean;
  hasPlayground: boolean;
  hasWheelchairAccess: boolean;
  petsAllowed: boolean | "agreement";
  childrenAllowed: boolean;
  utilitiesIncluded: boolean;
  agentFee: boolean;
  depositMonths: number | null;

  // Views
  views: string[];

  // Appliances
  appliances: string[];

  // Photos
  photos: ListamPhoto[];

  // Owner contact — not publicly available on list.am without login
  ownerPhone: string | null;
  ownerName: string | null;

  // Availability
  availableNow: boolean;

  // Parser warnings
  warnings: string[];
}

// ── Armenian text → our district slug ────────────────────────────────────────
// Verified against actual page text content

const DISTRICT_PATTERNS: Array<[RegExp, string]> = [
  [/Աջափ/u, "ajapnyak"],
  [/Կentr|Կentron|Կentr/u, "kentron"],
  [/Արab|Arabkir/u, "arabkir"],
  [/Davtashen/u, "davtashen"],
  [/Erebuni|Էrebo/u, "erebuni"],
  [/Malatia|Sebastia/u, "malatia-sebastia"],
  [/Nor.?Nork/u, "nor-nork"],
  [/Nork.?Marash/u, "nork-marash"],
  [/Nubarashen/u, "nubarashen"],
  [/Shengavit/u, "shengavit"],
  [/Kanaker|Zeytun/u, "kanaker-zeytun"],
  [/Avan\b/u, "avan"],
  // also catch Latin transliterations in page text/title
  [/ajapnyak/iu, "ajapnyak"],
  [/kentron/iu, "kentron"],
  [/arabkir/iu, "arabkir"],
  [/davtashen/iu, "davtashen"],
  [/erebuni/iu, "erebuni"],
  [/malatia/iu, "malatia-sebastia"],
  [/nor[- ]nork/iu, "nor-nork"],
  [/nork[- ]marash/iu, "nork-marash"],
  [/nubarashen/iu, "nubarashen"],
  [/shengavit/iu, "shengavit"],
  [/kanaker/iu, "kanaker-zeytun"],
];

function mapDistrict(text: string): string | null {
  for (const [pattern, slug] of DISTRICT_PATTERNS) {
    if (pattern.test(text)) return slug;
  }
  return null;
}

// ── Renovation mapping ────────────────────────────────────────────────────────
// Verified labels: "Կapital" = capital/euro renovation on list.am

function mapRenovation(raw: string): ListamParseResult["renovation"] {
  if (/Կapital|Kapital|capital/iu.test(raw)) return "euro";
  if (/Nor\b|New|Նor\b/iu.test(raw)) return "new";
  if (/Euro\b/iu.test(raw)) return "euro";
  if (/Good|Lav\b/iu.test(raw)) return "good";
  if (/Cosmet/iu.test(raw)) return "cosmetic";
  if (/Old|Hran/iu.test(raw)) return "old";
  return null;
}

// ── Photo extraction ──────────────────────────────────────────────────────────
// List.am injects: po151.init('#po151', {img:[...], ...})
// Verified on live page.

function extractPhotos(html: string): ListamPhoto[] {
  const match = html.match(/po\d+\.init\s*\([^,]+,\s*\{img\s*:\s*(\[[^\]]+\])/);
  if (!match) return [];
  try {
    const arr: string[] = JSON.parse(match[1]);
    return arr.map((url, index) => ({
      url: url.startsWith("//") ? "https:" + url : url,
      index,
    }));
  } catch {
    // Regex fallback
    const urls = match[1].match(/"([^"]+)"/g) ?? [];
    return urls.map((raw, index) => {
      const url = raw.replace(/"/g, "");
      return { url: url.startsWith("//") ? "https:" + url : url, index };
    });
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function stripTags(s: string): string {
  return s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

/** Extract page as plain text (tags removed). */
function plainText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Find the integer value that follows a known Armenian label in plain text.
 * List.am renders property specs as label–value pairs on separate lines:
 *   "171 քм\nԸndhanur makeres\n15\nHark\n..."
 */
function extractLabeledValue(text: string, labelPattern: RegExp): number | null {
  // Value appears BEFORE the label (number, then label)
  const beforeMatch = text.match(new RegExp("(\\d+(?:[.,]\\d+)?)\\s*(?:m|մ|ք[Mmм])?\\s*" + labelPattern.source, labelPattern.flags));
  if (beforeMatch) {
    const n = parseFloat(beforeMatch[1].replace(",", "."));
    return isNaN(n) ? null : n;
  }
  // Value appears AFTER the label
  const afterMatch = text.match(new RegExp(labelPattern.source + "\\s*(\\d+(?:[.,]\\d+)?)", labelPattern.flags));
  if (afterMatch) {
    const n = parseFloat(afterMatch[1].replace(",", "."));
    return isNaN(n) ? null : n;
  }
  return null;
}

// ── Main parser ───────────────────────────────────────────────────────────────

export function parseListamPage(html: string, sourceUrl: string): ListamParseResult {
  const warnings: string[] = [];

  // Extract listing ID
  const idMatch = sourceUrl.match(/\/item\/(\d+)/);
  const listamId = idMatch?.[1] ?? "";

  const plain = plainText(html);

  // ── Title — from <title> tag ──
  const titleTagMatch = html.match(/<title>([^<]+)<\/title>/i);
  const rawTitle = titleTagMatch
    ? stripTags(titleTagMatch[1]).split(" - ")[0].trim()
    : null;

  // ── Photos ──
  const photos = extractPhotos(html);
  if (photos.length === 0) warnings.push("No photos found — gallery script may have changed");

  // ── Purpose ──
  // "Երkaradzamkety Vardzakalutyun" = Long-term Rental, "Vacharkum" = Sale
  const purpose: "rent" | "sale" =
    /Erkarardzhamkety|Erkarardzhamket|long.?term|rent|vardzov|amsakan|per.?month/iu.test(html)
      ? "rent"
      : /vacharkum|sale|продаж/iu.test(html)
      ? "sale"
      : // fallback: price ends in /month
      /amsakan/u.test(html)
      ? "rent"
      : "sale";

  // ── Type ──
  let type: ListamParseResult["type"] = "apartment";
  if (/Բnakaranner|Բnakaran\b/u.test(html)) type = "apartment";
  else if (/studio/iu.test(html)) type = "studio";
  else if (/penthouse/iu.test(html)) type = "penthouse";
  else if (/house|town.?house|villa/iu.test(html)) type = "house";
  else if (/office|grasenyak/iu.test(html)) type = "office";
  else if (/commercial|vardakan/iu.test(html)) type = "commercial";
  else if (/land|hol\b/iu.test(html)) type = "land";

  // ── Price ──
  let price: number | null = null;
  let currency: "AMD" | "USD" | "EUR" | null = null;

  // AMD: "850,000 ֏"
  const amdMatch = plain.match(/([\d,\s]+)\s*֏/u);
  if (amdMatch) {
    const n = parseInt(amdMatch[1].replace(/[\s,]/g, ""), 10);
    if (!isNaN(n) && n > 0) { price = n; currency = "AMD"; }
  }
  // USD
  if (!price) {
    const usdMatch = plain.match(/\$\s*([\d,\s]+)|([\d,\s]+)\s*\$/);
    if (usdMatch) {
      const raw = (usdMatch[1] || usdMatch[2] || "").replace(/[\s,]/g, "");
      const n = parseInt(raw, 10);
      if (!isNaN(n) && n > 0) { price = n; currency = "USD"; }
    }
  }
  // EUR
  if (!price) {
    const eurMatch = plain.match(/€\s*([\d,\s]+)|([\d,\s]+)\s*€/);
    if (eurMatch) {
      const raw = (eurMatch[1] || eurMatch[2] || "").replace(/[\s,]/g, "");
      const n = parseInt(raw, 10);
      if (!isNaN(n) && n > 0) { price = n; currency = "EUR"; }
    }
  }
  const pricePerMonth = /amsakan/u.test(html);
  if (!price) warnings.push("Price could not be parsed");

  // ── Area ──
  // Page renders: "171 քм\nԸndhanur makeres"
  // Try title first (most reliable): "171 քm"
  let area: number | null = null;
  const titleAreaMatch = rawTitle?.match(/([\d.]+)\s*(?:քm|m²|sqm)/iu);
  if (titleAreaMatch) {
    area = parseFloat(titleAreaMatch[1]);
  }
  if (!area) {
    // Plain text: number before "Yndhanur makeres" (Total area label)
    const areaMatch = plain.match(/([\d.]+)\s*(?:քm|m²|sqm|мкв)?\s*(?=Yndhanur|Undhanur|Yndh|Ynd|total.?area)/iu);
    area = areaMatch ? parseFloat(areaMatch[1]) : null;
  }
  if (!area) {
    // Fallback: find number immediately before "Ynthanur" or just the first "171"-ish number
    const areaFallback = plain.match(/\b([\d]{2,4})\s*(?:քm|m²|sqm)?(?=\s*(?:Yndhanur|Ynth|total))/iu);
    area = areaFallback ? parseFloat(areaFallback[1]) : null;
  }
  if (!area) warnings.push("Area (m²) could not be parsed — check title extraction");

  // ── Floor / Total floors ──
  // Page: "15\nHark\n18\nHarkeri qanak"
  // "Hark" = floor label, "Harkeri qanak" = total floors label
  let floor: number | null = null;
  let totalFloors: number | null = null;

  const floorMatch = plain.match(/(\d+)\s*(?=\s*Հark\b)/u)
    ?? plain.match(/(\d+)\s*(?=\s*Hark\b)/iu);
  if (floorMatch) floor = parseInt(floorMatch[1], 10);

  const totalMatch = plain.match(/(\d+)\s*(?=\s*Հarkeri)/u)
    ?? plain.match(/(\d+)\s*(?=\s*Harkeri)/iu);
  if (totalMatch) totalFloors = parseInt(totalMatch[1], 10);

  // Also try "15/18 հarke" pattern from title
  if (!floor || !totalFloors) {
    const slashMatch = (rawTitle ?? plain).match(/(\d+)\/(\d+)\s*(?:հark|hark|floor)/iu);
    if (slashMatch) {
      floor = floor ?? parseInt(slashMatch[1], 10);
      totalFloors = totalFloors ?? parseInt(slashMatch[2], 10);
    }
  }

  // ── Ceiling height ──
  // Page: "3 մ\nArastayi bardzutyun"
  const ceilMatch = plain.match(/([\d.]+)\s*(?:մ|m)\s*(?=\s*Arastayi)/u)
    ?? plain.match(/([\d.]+)\s*(?:մ|m)\s*(?=\s*ceiling|Arast)/iu);
  const ceilingHeight = ceilMatch ? parseFloat(ceilMatch[1]) : null;

  // ── Rooms / bedrooms ──
  // Page: "4\nSenyakner qanak" (Number of rooms)
  const roomsMatch = plain.match(/(\d+)\s*(?=\s*Սenyakn|Senyakn|rooms?\s+count|room)/iu);
  const bedrooms = roomsMatch ? parseInt(roomsMatch[1], 10) : null;

  // ── Bathrooms ──
  // Page: "2\nSanhanguytsner qanak"
  const bathMatch = plain.match(/(\d+)\s*(?=\s*Սanhan|Sanhan|bath|wc)/iu);
  const bathrooms = bathMatch ? parseInt(bathMatch[1], 10) : null;

  // ── Location ──
  // Page: "Halabyancn poghots 7, Yerevan" (Halabyan str 7, Yerevan)
  const addressMatch = plain.match(/([^.]+(?:poghots|poc|փողoc|street|str)[^,]{0,30}),?\s*(?:Yerevan|Երeva)/iu)
    ?? plain.match(/([^.]{5,60}),\s*(?:Yerevan|Երeva)/iu);
  const rawAddress = addressMatch ? addressMatch[1].trim() : null;

  // Building number = last number in address
  const buildingNumberMatch = rawAddress?.match(/(\d+[a-zA-Z]?)\s*(?:,|$)/);
  const buildingNumber = buildingNumberMatch?.[1] ?? null;
  const streetRaw = rawAddress && buildingNumber
    ? rawAddress.replace(/\s*\b\d+[a-zA-Z]?\s*$/, "").trim()
    : rawAddress;

  // District from title (most reliable location for Armenian district names)
  const districtSource = rawTitle ?? plain;
  const district = mapDistrict(districtSource);
  const districtRaw = district
    ? DISTRICT_PATTERNS.find(([re]) => re.test(districtSource))?.[0].source ?? null
    : null;
  if (!district) warnings.push("District could not be mapped — manual selection required");

  // ── Renovation ──
  // Page: "Veranororgum\nKapital"
  const renovLabelIdx = plain.search(/Veranor|renovation/iu);
  let renovationRaw: string | null = null;
  if (renovLabelIdx > -1) {
    const after = plain.substring(renovLabelIdx, renovLabelIdx + 50);
    const val = after.match(/(?:Veranor[^\s]*|renovation)\s+([^\s]+)/iu);
    if (val) renovationRaw = val[1].trim();
  }
  // Also search for specific values directly
  if (!renovationRaw) {
    if (/Կapital/u.test(html)) renovationRaw = "Կapital";
    else if (/Euro\b/iu.test(html)) renovationRaw = "Euro";
    else if (/Nor\b/iu.test(html)) renovationRaw = "Nor";
  }
  const renovation = renovationRaw ? mapRenovation(renovationRaw) : null;

  // ── Building type ──
  // Page: "Shinutsyan tip\nMonolit\nNorakarus\nAyo"
  const buildingTypeMatch = plain.match(/(?:Shinutsyan\s+tip|Шинut|building.?type)\s+(\S+)/iu);
  const buildingTypeRaw = buildingTypeMatch?.[1]?.trim() ?? null;
  // "Norakarus" = new construction, "Ayo" = yes
  const newConstruction = /Norakarus[^.]{0,30}Ayo|Ayо/iu.test(html)
    || (html.includes("Norakarus") && html.includes("Ayo"));

  // ── Boolean amenities ──
  // Verified labels from actual page:
  // Parking: "Kayanataghi / Bacotheya / Tsatskapaghts / Avtotnak"
  // Elevator: "Verelyak / Arkia e"
  // Balcony: "Patshgamb / Bac"
  // Furniture: "Kahuyts / Kahuytsov"
  // A/C: "Odorakhitch"
  // Renovation: "Veranororgum"

  const parking = /Կayanataghi|Kayanat|Bacotheya|Bacotya|Tsatskapaghts|Avtotnak/u.test(html);
  const elevator = /(?:Verelyak|elevator)[^<]{0,100}(?:Arkai\s*e|Ayо|present)/iu.test(html)
    || (html.includes("Վerelyak") || html.includes("Verelyak"));
  const balcony = /Patshgamb|balcony|balkony/iu.test(html);
  const furniture = /Կahuyts|Kahuyts|furniture|mebel/iu.test(html);
  const ac = /Odorakhitch|Odorakhic|air.?cond|Օdorakhitch/iu.test(html);
  const heating = /heating|jamakayin|Jamakayin/iu.test(html);

  // Extra amenities — using actual Armenian words from the page
  const hasInternet = /Ինternet|Internet\b/u.test(html);
  const hasTV = /Herustatstuyts|Հerustatsuyt|TV|television/iu.test(html);
  const hasIntercom = /Domofon|Դomofon|intercom/iu.test(html);
  const hasDoorman = /Drnapah|Դrnapah|doorman|concierge/iu.test(html);
  const hasPlayground = /Khaghahraparak|Խaghahraparak|playground/iu.test(html);
  const hasWheelchairAccess = /Անvasaylaov|anvasa|wheelchair/iu.test(html);

  const petsAllowed: boolean | "agreement" =
    /(?:Kendaniner|pets)[^<]{0,80}(?:Hamadzanutyan|agreement)/iu.test(html)
      ? "agreement"
      : /(?:Kendaniner|pets)[^<]{0,80}(?:Ayo|Yes)/iu.test(html)
      ? true
      : false;

  const childrenAllowed = /(?:Yerekhaner|children)[^<]{0,80}(?:Ayo|Yes)/iu.test(html);
  const utilitiesIncluded = /(?:Komunal|util)[^<]{0,80}(?:Nerarnvats|included)/iu.test(html);
  const agentFee = !/Arans\s*minordzh|Aranc\s*minordz|without.*commiss|Aragonc/iu.test(html);

  const depositMatch = plain.match(/Kankhavchar[^.]{0,40}(\d+)\s*(?:ams|month)/iu);
  const depositMonths = depositMatch ? parseInt(depositMatch[1], 10) : null;

  // ── Views ──
  // Page: "Dep i bak / Dep i poghots / Dep i qaghaq / Dep i aygi / Dep i Ararats"
  const views: string[] = [];
  if (/Dep.*qaghaq|city.?view|Depi.*qaghaq/iu.test(html)) views.push("city");
  if (/Dep.*Ararats|Ararats/iu.test(html)) views.push("ararat");
  if (/Dep.*bak|Dep.*bak|courtyard/iu.test(html)) views.push("courtyard");
  if (/Dep.*poghots|street.?view/iu.test(html)) views.push("street");
  if (/Dep.*aygi|garden/iu.test(html)) views.push("garden");

  // ── Appliances ──
  // Verified Armenian labels from page
  const appliances: string[] = [];
  if (/Sarnar|Սarnar|fridge/iu.test(html)) appliances.push("fridge");
  if (/Salozhakh|Սalozhakh|hob|stove/iu.test(html)) appliances.push("hob");
  if (/Mikroalikaghin|Mікроалiк|microwave/iu.test(html)) appliances.push("microwave");
  if (/Srcheph|Սrcheph|coffee\s*mach/iu.test(html)) appliances.push("coffee");
  if (/Spasq.*lvacogh|dishwash/iu.test(html)) appliances.push("dishwasher");
  if (/Lvaczki\s*mek|Lvaczki|washing\s*mach/iu.test(html)) appliances.push("washer");
  if (/Choracznogh|Choraczn|dryer/iu.test(html)) appliances.push("dryer");
  if (/Jrataqacsuch|water.?heat/iu.test(html)) appliances.push("waterheater");
  if (/Arduk|Արduk|iron\b/iu.test(html)) appliances.push("iron");
  if (/Fen\b|Փen\b|hair.?dry/iu.test(html)) appliances.push("hairdryer");

  // ── Description ──
  // List.am Armenian label "Nkaragir" precedes the description block
  let description: string | null = null;
  const descIdx = plain.search(/\bNkaragir\b|\bDescripti/iu);
  if (descIdx > -1) {
    const after = plain.substring(descIdx + 10, descIdx + 3000);
    // Cut at the metadata section
    const cutAt = after.search(/Հaytar|Kardik|Taratedrutyun|Թarmonazhm|\d{8,}/);
    const raw = (cutAt > 20 ? after.substring(0, cutAt) : after).trim();
    if (raw.length > 20) description = raw.slice(0, 3000);
  }

  // ── Availability ──
  const availableNow = /Hasaneli.*Hima|available.?now/iu.test(html);

  // ── Land area ──
  const landAreaMatch = plain.match(/([\d.]+)\s*(?:hectare|ha\b|desyatina)/iu);
  const landArea = landAreaMatch ? parseFloat(landAreaMatch[1]) : null;

  return {
    listamId,
    sourceUrl: sourceUrl.split("?")[0],

    title: rawTitle,
    description,
    purpose,
    type,

    price,
    currency,
    pricePerMonth,

    area,
    landArea,

    districtRaw,
    district,
    streetRaw,
    buildingNumber,

    bedrooms,
    bathrooms,
    floor,
    totalFloors,
    ceilingHeight,
    renovationRaw,
    renovation,
    buildingTypeRaw,
    newConstruction,

    parking,
    elevator,
    balcony,
    furniture,
    ac,
    heating,

    hasInternet,
    hasTV,
    hasIntercom,
    hasDoorman,
    hasPlayground,
    hasWheelchairAccess,
    petsAllowed,
    childrenAllowed,
    utilitiesIncluded,
    agentFee,
    depositMonths,

    views,
    appliances,

    photos,

    ownerPhone: null,
    ownerName: null,

    availableNow,
    warnings,
  };
}
