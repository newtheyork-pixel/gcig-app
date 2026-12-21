/**
 * A saved snapshot's date is a calendar day, not a moment.
 *
 * The server stores it at UTC midnight. Read as a moment, that is the
 * evening before anywhere in the Americas, so the chart labelled every
 * point a day early, weekend tests ran on the wrong weekday, and the
 * benchmark was matched to the day before. The day is rebuilt here as
 * local noon, which is that calendar day in every time zone.
 */
export function snapshotDay(value) {
  const [y, m, d] = String(value).slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d, 12);
}

// The local calendar day of a Date, as YYYY-MM-DD.
export function dayKey(date) {
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${m}-${d}`;
}
