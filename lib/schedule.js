// Subscription schedules. Every option repeats on the same weekday, so each
// automatic charge lines up with exactly one bake.
export const FREQUENCIES = {
  weekly: { label: "Every week", weeks: 1 },
  biweekly: { label: "Every 2 weeks", weeks: 2 },
  monthly: { label: "Every 4 weeks (about monthly)", weeks: 4 },
};

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function keyToUtcDate(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function utcDateToKey(date) {
  return date.toISOString().slice(0, 10);
}

export function addDaysKey(key, days) {
  const d = keyToUtcDate(key);
  d.setUTCDate(d.getUTCDate() + days);
  return utcDateToKey(d);
}

export function nextDeliveryDate(key, frequency) {
  return addDaysKey(key, 7 * (FREQUENCIES[frequency]?.weeks || 1));
}

// The first `count` delivery dates starting on `startKey`.
export function deliveryDates(startKey, frequency, count) {
  const dates = [startKey];
  while (dates.length < count) dates.push(nextDeliveryDate(dates[dates.length - 1], frequency));
  return dates;
}

export function weekdayName(key) {
  return WEEKDAYS[keyToUtcDate(key).getUTCDay()];
}

// "every Friday", "every other Friday", "every 4th Friday"
export function describeSchedule(startKey, frequency) {
  const day = weekdayName(startKey);
  if (frequency === "biweekly") return `every other ${day}`;
  if (frequency === "monthly") return `every 4th ${day}`;
  return `every ${day}`;
}
