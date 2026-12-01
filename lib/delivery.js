// Local delivery: $8 to addresses within 5 miles (straight line) of the
// bakery in Alpine, Utah.
export const DELIVERY_FEE_CENTS = 800;
export const DELIVERY_MAX_MILES = 5;
const BAKERY = { lat: 40.4608608, lon: -111.7764627 }; // 90 E Pioneer Rd, Alpine

function milesBetween(a, b) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(h));
}

async function fetchJson(url, headers = {}) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(6000) });
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json();
}

// Photon first (it finds Alpine street addresses well), Nominatim as backup.
// Only street- or house-level matches in Utah count, so "Alpine, UT" alone
// isn't accepted as an address.
async function geocode(address) {
  const q = encodeURIComponent(address);
  try {
    const data = await fetchJson(
      `https://photon.komoot.io/api/?limit=3&lat=${BAKERY.lat}&lon=${BAKERY.lon}&q=${q}`
    );
    const hit = (data.features || []).find(
      (f) =>
        ["house", "street"].includes(f.properties?.type) &&
        /utah/i.test(f.properties?.state || "")
    );
    if (hit) {
      const p = hit.properties;
      const line = [p.housenumber, p.street || p.name].filter(Boolean).join(" ");
      return {
        lat: hit.geometry.coordinates[1],
        lon: hit.geometry.coordinates[0],
        label: [line, p.city, "UT"].filter(Boolean).join(", "),
      };
    }
  } catch (e) {
    // fall through to the backup
  }
  try {
    const data = await fetchJson(
      `https://nominatim.openstreetmap.org/search?format=json&limit=3&countrycodes=us&addressdetails=1&q=${q}`,
      { "User-Agent": "AlpineBakery/1.0 (alpinebakery.org)" }
    );
    const hit = data.find(
      (r) => /utah/i.test(r.address?.state || "") && (r.address?.road || r.address?.house_number)
    );
    if (hit) {
      const a = hit.address;
      const line = [a.house_number, a.road].filter(Boolean).join(" ");
      return {
        lat: Number(hit.lat),
        lon: Number(hit.lon),
        label: [line, a.city || a.town || a.village, "UT"].filter(Boolean).join(", "),
      };
    }
  } catch (e) {
    // no result from either
  }
  return null;
}

// Returns { ok: true, miles, label } or { ok: false, error }.
export async function checkDeliveryAddress(address) {
  const text = String(address || "").trim();
  if (text.length < 6 || text.length > 200) {
    return { ok: false, error: "Enter the full delivery address (street, city)." };
  }
  const place = await geocode(/utah|\but\b/i.test(text) ? text : `${text}, Utah`);
  if (!place) {
    return {
      ok: false,
      error: "We couldn't find that address. Check the street and city, or choose pickup.",
    };
  }
  const miles = milesBetween(BAKERY, place);
  if (miles > DELIVERY_MAX_MILES) {
    return {
      ok: false,
      error: `That address is about ${miles.toFixed(1)} miles away. We deliver within ${DELIVERY_MAX_MILES} miles of Alpine. Please choose pickup instead.`,
    };
  }
  return { ok: true, miles: Math.round(miles * 10) / 10, label: place.label };
}
