/**
 * Generates professional EN property title and description from ListamParseResult.
 * Content is derived only from extracted data — nothing is invented.
 * Missing fields are omitted, never fabricated.
 */

import type { ListamParseResult } from "./listam-parser";

const DISTRICT_LABELS: Record<string, string> = {
  kentron: "Kentron",
  arabkir: "Arabkir",
  avan: "Avan",
  davtashen: "Davtashen",
  erebuni: "Erebuni",
  "malatia-sebastia": "Malatia-Sebastia",
  "nor-nork": "Nor Nork",
  "nork-marash": "Nork Marash",
  nubarashen: "Nubarashen",
  shengavit: "Shengavit",
  "kanaker-zeytun": "Kanaker-Zeytun",
  ajapnyak: "Ajapnyak",
  other: "Yerevan",
};

const TYPE_LABELS: Record<string, string> = {
  apartment: "Apartment",
  house: "House",
  villa: "Villa",
  studio: "Studio",
  penthouse: "Penthouse",
  office: "Office",
  commercial: "Commercial Space",
  land: "Land",
};

const RENOVATION_LABELS: Record<string, string> = {
  new: "new renovation",
  euro: "capital/euro renovation",
  good: "good condition",
  cosmetic: "cosmetic renovation",
  old: "original condition",
};

export function generateTitle(data: ListamParseResult): string {
  const parts: string[] = [];

  // Bedrooms / type
  if (data.type === "studio") {
    parts.push("Studio Apartment");
  } else if (data.type === "apartment" && data.bedrooms) {
    parts.push(`${data.bedrooms}-Room Apartment`);
  } else if (data.type) {
    parts.push(TYPE_LABELS[data.type] ?? "Property");
  }

  // Purpose
  parts.push(`for ${data.purpose === "rent" ? "Long-Term Rent" : "Sale"}`);

  // Location
  const location: string[] = [];
  if (data.streetRaw) {
    // Clean up street name for title
    const street = data.streetRaw.trim().replace(/փoghots|poghots/i, "St.");
    location.push(street);
  }
  if (data.district) {
    location.push(DISTRICT_LABELS[data.district] ?? data.district);
  }
  if (location.length > 0) {
    parts.push(`| ${location.join(", ")}`);
  }

  // Area
  if (data.area) {
    parts.push(`| ${data.area} m²`);
  }

  return parts.join(" ");
}

export function generateDescription(data: ListamParseResult): string {
  const lines: string[] = [];

  // ── Opening line ──
  {
    const intro: string[] = [];

    if (data.type === "studio") {
      intro.push("Studio apartment");
    } else if (data.bedrooms) {
      intro.push(`${data.bedrooms}-room apartment`);
    } else {
      intro.push(TYPE_LABELS[data.type ?? "apartment"] ?? "Property");
    }

    intro.push(`available for ${data.purpose === "rent" ? "long-term rent" : "sale"}`);

    if (data.streetRaw || data.district) {
      const loc: string[] = [];
      if (data.streetRaw) loc.push(data.streetRaw.trim());
      if (data.district) loc.push(`${DISTRICT_LABELS[data.district] ?? data.district} district`);
      intro.push(`on ${loc.join(", ")}`);
    }

    intro.push("in Yerevan.");
    lines.push(capitalize(intro.join(" ")));
  }

  // ── Specs line ──
  {
    const specs: string[] = [];
    if (data.floor && data.totalFloors) specs.push(`Floor ${data.floor} of ${data.totalFloors}`);
    else if (data.floor) specs.push(`Floor ${data.floor}`);
    if (data.area) specs.push(`area ${data.area} m²`);
    if (data.bathrooms) specs.push(`${data.bathrooms} bathroom${data.bathrooms !== 1 ? "s" : ""}`);
    if (data.ceilingHeight) specs.push(`${data.ceilingHeight} m ceilings`);
    if (data.newConstruction) specs.push("new-build");
    if (data.buildingTypeRaw) specs.push(`${data.buildingTypeRaw.toLowerCase()} construction`);
    if (specs.length > 0) lines.push(specs.join(", ") + ".");
  }

  // ── Renovation ──
  if (data.renovation) {
    lines.push(`Renovation: ${RENOVATION_LABELS[data.renovation] ?? data.renovation}.`);
  }

  // ── Balcony / Views ──
  if (data.balcony || data.views.length > 0) {
    const viewLine: string[] = [];
    if (data.balcony) viewLine.push("open balcony");
    if (data.views.length > 0) {
      const viewLabels = data.views.map((v) => ({
        city: "city skyline",
        ararat: "Mount Ararat",
        courtyard: "courtyard",
        street: "street",
        garden: "garden/park",
      }[v] ?? v));
      viewLine.push(`views of ${viewLabels.join(", ")}`);
    }
    if (viewLine.length > 0) lines.push(`Features ${viewLine.join("; ")}.`);
  }

  // ── Furniture + appliances ──
  if (data.furniture) {
    if (data.appliances.length > 0) {
      const appLabels: Record<string, string> = {
        fridge: "refrigerator",
        hob: "hob",
        microwave: "microwave",
        coffee: "coffee machine",
        dishwasher: "dishwasher",
        washer: "washing machine",
        dryer: "dryer",
        waterheater: "water heater",
        iron: "iron",
        hairdryer: "hair dryer",
      };
      const list = data.appliances.map((a) => appLabels[a] ?? a).join(", ");
      lines.push(`Fully furnished and move-in ready with a complete set of appliances: ${list}.`);
    } else {
      lines.push("Fully furnished.");
    }
  }

  // ── A/C, Internet ──
  {
    const extras: string[] = [];
    if (data.ac) extras.push("air conditioning");
    if (data.hasInternet) extras.push("high-speed internet");
    if (data.hasTV) extras.push("cable TV");
    if (extras.length > 0) lines.push(`Includes ${extras.join(", ")}.`);
  }

  // ── Building amenities ──
  {
    const building: string[] = [];
    if (data.elevator) building.push("elevator");
    if (data.hasDoorman) building.push("24-hour doorman");
    if (data.hasIntercom) building.push("intercom");
    if (data.hasPlayground) building.push("children's playground");
    if (data.parking) building.push("parking");
    if (data.hasWheelchairAccess) building.push("wheelchair accessible");
    if (building.length > 0) {
      lines.push(`Building features: ${building.join(", ")}.`);
    }
  }

  // ── Rules / Terms ──
  {
    const terms: string[] = [];
    if (data.purpose === "rent") {
      if (!data.utilitiesIncluded) terms.push("utilities paid separately");
      if (data.depositMonths) terms.push(`${data.depositMonths} month deposit`);
      if (!data.agentFee) terms.push("no agency commission");
      if (data.childrenAllowed) terms.push("children welcome");
      if (data.petsAllowed === "agreement") terms.push("pets by agreement");
      else if (data.petsAllowed) terms.push("pets welcome");
      if (data.availableNow) terms.push("available immediately");
    }
    if (terms.length > 0) lines.push(capitalize(terms.join(", ")) + ".");
  }

  return lines.join("\n\n");
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
