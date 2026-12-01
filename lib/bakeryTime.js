export const MIN_NOTICE_HOURS = 48;
export const BAKERY_TIME_ZONE = "America/Denver";

// Turns a date + time the customer chose ("2026-11-07", "10:00"), which is
// Utah local time, into the real moment it happens. The server runs on UTC.
export function bakeryLocalToDate(dateStr, timeStr) {
  const asIfUtc = new Date(`${dateStr}T${timeStr}:00Z`);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: BAKERY_TIME_ZONE,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(asIfUtc)
      .map((p) => [p.type, p.value])
  );
  const utahWallClockAsUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second)
  );
  const offsetMs = utahWallClockAsUtc - asIfUtc.getTime();
  return new Date(asIfUtc.getTime() - offsetMs);
}

// Today's date in Utah as "YYYY-MM-DD".
export function bakeryTodayKey() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: BAKERY_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

// Checks a chosen date + time against today, days off, the 48-hour notice
// and the owner's current hours. Returns an error message, or null if fine.
export async function checkPickupSlot(db, dateStr, timeStr, word = "pickup") {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return `Please choose a ${word} date.`;
  if (!timeStr || !/^\d{2}:\d{2}$/.test(timeStr)) return `Please choose a ${word} time.`;
  const blocked = await db.execute({ sql: "SELECT 1 FROM blocked_dates WHERE date = ?", args: [dateStr] });
  if (blocked.rows.length > 0) return `That ${word} date just became unavailable. Please pick another.`;
  if (dateStr < bakeryTodayKey()) return `That ${word} date has already passed. Please pick another.`;
  const cutoff = new Date(Date.now() + MIN_NOTICE_HOURS * 60 * 60 * 1000);
  if (bakeryLocalToDate(dateStr, timeStr) < cutoff) {
    return `We need at least ${MIN_NOTICE_HOURS} hours' notice. Please pick a later date or time.`;
  }
  const settings = (await db.execute("SELECT * FROM settings WHERE id = 1")).rows[0];
  if (settings && (timeStr < settings.pickup_start || timeStr > settings.pickup_end)) {
    return `That time is outside our current hours. Please pick another.`;
  }
  return null;
}
