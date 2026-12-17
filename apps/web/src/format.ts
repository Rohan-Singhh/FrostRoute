/** "05:00 IST" + 540 minutes -> "14:00 IST". Falls back to T+HH:MM if the label has no time. */
export function clockAt(minute: number, startLabel: string): string {
  const match = /^(\d{1,2}):(\d{2})\s*(.*)$/.exec(startLabel);
  const hhmm = (total: number) =>
    `${String(Math.floor(total / 60) % 24).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
  if (!match) return `T+${hhmm(minute)}`;
  const start = Number(match[1]) * 60 + Number(match[2]);
  const total = start + minute;
  const dayOffset = Math.floor(total / 1440);
  const suffix = match[3] ? ` ${match[3]}` : "";
  return `${hhmm(total)}${suffix}${dayOffset ? ` (+${dayOffset}d)` : ""}`;
}

export const kg = (grams: number) =>
  `${(grams / 1000).toLocaleString("en-IN", { maximumFractionDigits: 1 })} kg`;

export const rupees = (paise: number) =>
  `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

export const pct = (part: number, whole: number) =>
  whole ? `${Math.round((part / whole) * 100)}%` : "–";
