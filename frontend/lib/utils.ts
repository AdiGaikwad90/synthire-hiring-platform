import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function initials(name: string): string {
  if (!name?.trim()) return "";
  return name
    .trim()
    .split(/\s+/)
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

// ── Date formatting ──────────────────────────────────────────────────────────
//
// Always use these. A bare `toLocaleDateString()` follows the VIEWER's browser
// locale, so the same screen renders "9/8/2026" for one user and "08/09/2026"
// for another. Every helper below pins "en-US" so output is identical
// everywhere, and returns an em dash for a missing or unparseable value rather
// than the string "Invalid Date".

const EMPTY = "—";

// What a column filled by the database default holds: UTC, with no zone marker.
const DB_TIMESTAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

function toDate(d: Date | string | null | undefined): Date | null {
  if (d === null || d === undefined || d === "") return null;
  // `new Date("2026-11-29 06:30:00")` would read it as LOCAL time — wrong by the viewer's UTC offset.
  const date = typeof d === "string" ? new Date(DB_TIMESTAMP.test(d) ? `${d.replace(" ", "T")}Z` : d) : d;
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "Sep 8, 2026" — default for any date shown in a list or detail row. */
export function formatDate(d: Date | string | null | undefined): string {
  const date = toDate(d);
  return date
    ? date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
    : EMPTY;
}

/** "Monday, September 8" — page headers only. */
export function formatDateLong(d: Date | string | null | undefined): string {
  const date = toDate(d);
  return date
    ? date.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })
    : EMPTY;
}

/** "02:30 PM" — when the date is already implied by context. */
export function formatTime(d: Date | string | null | undefined): string {
  const date = toDate(d);
  return date
    ? date.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })
    : EMPTY;
}

/** "Mon, Sep 8, 02:30 PM" — scheduling surfaces needing both. */
export function formatDateTime(d: Date | string | null | undefined): string {
  const date = toDate(d);
  return date
    ? date.toLocaleDateString("en-US", {
        weekday: "short",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : EMPTY;
}

/**
 * "1 candidate", "3 candidates", "0 candidates" — a count with its noun. Give
 * the plural when it is not the noun plus "s". A count that is not a number is 0.
 * Counts used to be printed with a fixed plural: "1 applicants" (SYN-029).
 */
export function plural(count: number, one: string, many: string = `${one}s`): string {
  const n = typeof count === "number" && Number.isFinite(count) ? count : 0;
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

/**
 * The values that are there, joined by " · " — none before the first, none
 * after the last, none for a value that is missing or blank. A separator used
 * to be printed regardless: "30 min ·", "· Seattle, WA" (SYN-029). Empty when
 * nothing is there, so the caller can leave the line out.
 */
export function joinPresent(parts: readonly (string | number | null | undefined)[], separator = " · "): string {
  return parts
    .map((part) => (typeof part === "number" ? (Number.isFinite(part) ? String(part) : "") : typeof part === "string" ? part.trim() : ""))
    .filter((part) => part !== "")
    .join(separator);
}

/**
 * The texts of a list, each once, in their first order — the same word in
 * another case or with spaces around it counts once. For chips: a resume that
 * lists "SQL" twice gave two chips with one React key (SYN-031). Blanks and
 * values that are not text are left out.
 */
export function uniqueTexts(list: readonly unknown[] | null | undefined): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const text = typeof item === "string" ? item.trim() : "";
    const key = text.toLowerCase();
    if (!text || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

/** "no_show" → "No show": a stored code made readable, for a value no label map knows yet. Nothing, or not text, is "". */
export function humanize(code: string): string {
  if (typeof code !== "string") return "";
  const words = code.replace(/[_-]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** "September" for 9 — a month by its number, 1 to 12, always in English. For a calendar header. */
export function monthName(month: number): string {
  if (!Number.isInteger(month) || month < 1 || month > 12) return EMPTY;
  return new Date(Date.UTC(2000, month - 1, 1)).toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });
}

/**
 * The viewer's current day as two instants: local midnight (inclusive) and the
 * next local midnight (exclusive). For asking the API about "today" — the
 * server does not know the viewer's zone (SYN-010).
 */
export function localDayRange(now: Date = new Date()): { from: string; to: string } {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return { from: start.toISOString(), to: end.toISOString() };
}

/**
 * Two calendar days the viewer picked (`YYYY-MM-DD`, as `<input type="date">`
 * gives them), both included, as the API's `from` (inclusive) and `to`
 * (exclusive): the first day's local midnight and the local midnight after the
 * last day (SYN-055). A day left empty, or not a real date, is left out. Null
 * when the first day is after the last.
 */
export function localDaysRange(fromDay: string, toDay: string): { from?: string; to?: string } | null {
  const day = (v: string, offset: number) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    if (!m) return undefined;
    const d = new Date(+m[1], +m[2] - 1, +m[3]);
    if (d.getMonth() !== +m[2] - 1 || d.getDate() !== +m[3]) return undefined;
    return new Date(+m[1], +m[2] - 1, +m[3] + offset).toISOString();
  };
  const from = day(fromDay, 0);
  const to = day(toDay, 1);
  if (from && to && Date.parse(from) >= Date.parse(to)) return null;
  return { ...(from ? { from } : {}), ...(to ? { to } : {}) };
}

/** The viewer's calendar day as `YYYY-MM-DD`, the form `localDaysRange` and `<input type="date">` take (SYN-102). Empty for an invalid date. */
export function localDayKey(now: Date = new Date()): string {
  if (isNaN(now.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Whether a time falls on the viewer's calendar day — not the UTC date (SYN-065). */
export function isLocalToday(d: Date | string | null | undefined, now: Date): boolean {
  const date = toDate(d);
  if (!date) return false;
  const { from, to } = localDayRange(now);
  return date.getTime() >= Date.parse(from) && date.getTime() < Date.parse(to);
}

/** "Good morning" / "Good afternoon" / "Good evening", by the hour of the viewer's clock. */
export function greeting(now: Date): string {
  const hour = now.getHours();
  return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

/**
 * "Just now", "5 min ago", "3 h ago", "2 days ago", then the date — for feeds,
 * where how long ago matters more than the clock time. A time more than a
 * minute in the future is shown as a date and time.
 */
export function formatRelative(d: Date | string | null | undefined, now: Date = new Date()): string {
  const date = toDate(d);
  if (!date) return EMPTY;
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60_000);
  // Up to a minute ahead is clock skew between this browser and the server, not the future.
  if (minutes < -1) return formatDateTime(date);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`;
  const days = Math.floor(minutes / (24 * 60));
  return days < 7 ? `${days} day${days === 1 ? "" : "s"} ago` : formatDate(date);
}

/** The longest double click a system allows by default. */
const DOUBLE_CLICK_MS = 500;

/**
 * The callbacks of a write that runs behind a click guard (a ref set in the
 * click), for a control that is still on screen after the answer (SYN-111).
 * A failure clears the guard at once: a retry is not a double click. A success
 * clears it 500 ms later, as long as the longest double click a system allows
 * by default: the second click of a double click can come after a fast answer,
 * and a guard cleared at the answer would let it send again.
 */
export function guardedBy<Data = unknown, Failure = unknown>(
  guard: { current: boolean },
  on: { onSuccess?: (data: Data) => void; onError?: (error: Failure) => void } = {},
) {
  return {
    onSuccess: (data: Data) => { setTimeout(() => { guard.current = false; }, DOUBLE_CLICK_MS); on.onSuccess?.(data); },
    onError: (error: Failure) => { guard.current = false; on.onError?.(error); },
  };
}

/**
 * Was `at` (a `Date.now()` value; 0 for never) less than a double click ago?
 * For a button that takes the place of the one just clicked: the second click
 * of a double click must not press it (SYN-138). The distance is taken both
 * ways, so a clock that is set back does not leave the button dead.
 */
export function withinDoubleClick(at: number): boolean {
  return Math.abs(Date.now() - at) < DOUBLE_CLICK_MS;
}
