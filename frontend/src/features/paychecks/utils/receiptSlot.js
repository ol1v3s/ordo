const DAY_MS = 86400000;

function dayNumber(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const time = Date.UTC(year, month - 1, day);
  return Number.isNaN(time) ? null : Math.round(time / DAY_MS);
}

// Picks the offered slot a deposit belongs to: the slot whose expected range
// contains the date, else the nearest anchor (a tie picks the earlier one).
// Returns null with no slots or an unusable date for a nearest comparison.
export function pickReceiptSlot(slots, date) {
  if (!Array.isArray(slots) || slots.length === 0) return null;
  const day = dayNumber(date);
  if (day === null) return slots[0];
  const inRange = slots.find((slot) => {
    const from = dayNumber(slot.earliestExpectedDate);
    const to = dayNumber(slot.latestExpectedDate);
    return from !== null && to !== null && day >= from && day <= to;
  });
  if (inRange) return inRange;
  let best = null;
  let bestDistance = Infinity;
  for (const slot of slots) {
    const anchor = dayNumber(slot.anchor);
    if (anchor === null) continue;
    const distance = Math.abs(day - anchor);
    if (distance < bestDistance || (distance === bestDistance && anchor < dayNumber(best.anchor))) {
      best = slot;
      bestDistance = distance;
    }
  }
  return best ?? slots[0];
}

// Today clamped into the slot's expected range, so the slot picker lands on that slot.
export function dateForReceiptSlot(slot, today) {
  if (today < slot.earliestExpectedDate) return slot.earliestExpectedDate;
  if (today > slot.latestExpectedDate) return slot.latestExpectedDate;
  return today;
}

// The offered slot with this anchor, only when the picker agrees with the clamped date; else null.
export function targetReceiptSlot(slots, anchor, today) {
  if (!Array.isArray(slots)) return null;
  const slot = slots.find((candidate) => candidate.anchor === anchor);
  if (!slot) return null;
  return pickReceiptSlot(slots, dateForReceiptSlot(slot, today))?.anchor === anchor ? slot : null;
}
