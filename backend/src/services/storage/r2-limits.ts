import type { D1Database, KVNamespace } from '@cloudflare/workers-types'
import { AppError } from '../../types/api'

// ── What is counted, and where (SYN-135) ─────────────────────────────────────
//
// Two numbers guard the R2 free tier (10 GB stored, 1M Class A ops a month):
//   - uploads this month (PutObject, Class A)
//   - bytes stored
// Both are rows in D1 `r2_usage` and change with one atomic UPDATE each.
//
// They were KV values until SYN-135. KV allows 1,000 writes a day, and at 900
// the quota guard answers 503 to every API request (services/budget/quotas.ts).
// An upload spent three KV writes and each file view one, so about 900 views a
// day stopped the whole service. No file operation writes to KV now.
//
// Not counted:
//   - file views (GetObject, Class B). The free tier has 10M a month; the
//     count cost one KV write for each view and its limit was never in reach.
//   - deletes (DeleteObject is free). A delete only lowers the stored bytes.

export interface R2LimitConfig {
  enabled: boolean
  maxStorageBytes: number          // hard cap on total stored bytes
  maxClassAOpsMonthly: number      // PutObject (upload) count per calendar month
}

// A row's key is the name the counter had in KV, so `carriedOver()` finds the old value.
const STORAGE_KEY = 'r2:storage:bytes'
const uploadsKey = () => `r2:ops:class_a:${new Date().toISOString().slice(0, 7)}` // UTC month

/**
 * The value KV held for a counter before SYN-135, or 0. Read only while D1 has
 * no row for the counter: the first change makes the row, and D1 is the only
 * source after that. A new month's upload count starts the same way, at 0.
 */
async function carriedOver(kv: KVNamespace, key: string): Promise<number> {
  const value = Number.parseInt((await kv.get(key)) ?? '', 10)
  return value > 0 ? value : 0
}

async function readCounters(db: D1Database, kv: KVNamespace): Promise<{ uploads: number; storedBytes: number }> {
  const monthKey = uploadsKey()
  const { results } = await db
    .prepare('SELECT key, value FROM r2_usage WHERE key IN (?, ?)')
    .bind(monthKey, STORAGE_KEY)
    .all<{ key: string; value: number }>()
  const read = (key: string) => results.find((r) => r.key === key)?.value ?? carriedOver(kv, key)
  const [uploads, storedBytes] = await Promise.all([read(monthKey), read(STORAGE_KEY)])
  return { uploads, storedBytes }
}

/** Adds `delta` to a counter in one statement, so changes at the same moment all count. Never below 0. */
async function add(db: D1Database, kv: KVNamespace, key: string, delta: number): Promise<void> {
  const update = () =>
    db
      .prepare(`UPDATE r2_usage SET value = MAX(0, value + ?), updated_at = datetime('now') WHERE key = ?`)
      .bind(delta, key)
      .run()
  if ((await update()).meta.changes > 0) return
  // No row yet. OR IGNORE: of several first changes at once, one makes the row and all then add to it.
  await db.prepare('INSERT OR IGNORE INTO r2_usage (key, value) VALUES (?, ?)').bind(key, await carriedOver(kv, key)).run()
  await update()
}

// ── Pre-flight check ──────────────────────────────────────────────────────────

export async function assertUploadAllowed(
  db: D1Database,
  kv: KVNamespace,
  config: R2LimitConfig,
  incomingBytes: number
): Promise<void> {
  if (!config.enabled) return

  const { uploads, storedBytes } = await readCounters(db, kv)

  if (uploads >= config.maxClassAOpsMonthly) {
    throw new AppError(
      `R2 Class A operation limit reached for this month ` +
      `(${uploads.toLocaleString()} / ${config.maxClassAOpsMonthly.toLocaleString()} ops). ` +
      'Resume uploads are paused until the 1st of next month.',
      503
    )
  }

  if (storedBytes + incomingBytes > config.maxStorageBytes) {
    const usedGB = (storedBytes / 1024 ** 3).toFixed(2)
    const limitGB = (config.maxStorageBytes / 1024 ** 3).toFixed(1)
    throw new AppError(
      `R2 storage limit reached (${usedGB} GB used / ${limitGB} GB limit). ` +
      'Delete unused resumes or raise R2_MAX_STORAGE_BYTES in wrangler.toml.',
      507
    )
  }
}

// ── Post-operation bookkeeping ────────────────────────────────────────────────

export async function recordUpload(db: D1Database, kv: KVNamespace, bytes: number): Promise<void> {
  await Promise.all([add(db, kv, uploadsKey(), 1), add(db, kv, STORAGE_KEY, bytes)])
}

/** `bytes` is the size the bucket reported for the file that was deleted. */
export async function recordDeletion(db: D1Database, kv: KVNamespace, bytes: number): Promise<void> {
  await add(db, kv, STORAGE_KEY, -bytes)
}

// ── Usage snapshot (for analytics endpoint) ───────────────────────────────────

export interface R2UsageSnapshot {
  storage_bytes: number
  storage_gb: number
  storage_limit_bytes: number
  storage_used_pct: number
  class_a_ops_this_month: number      // PutObject (uploads)
  class_a_ops_limit: number
  class_a_used_pct: number
  limits_enabled: boolean
}

export async function getR2Usage(
  db: D1Database,
  kv: KVNamespace,
  config: R2LimitConfig
): Promise<R2UsageSnapshot> {
  const { uploads, storedBytes } = await readCounters(db, kv)

  return {
    storage_bytes: storedBytes,
    storage_gb: parseFloat((storedBytes / 1024 ** 3).toFixed(3)),
    storage_limit_bytes: config.maxStorageBytes,
    storage_used_pct: parseFloat(((storedBytes / config.maxStorageBytes) * 100).toFixed(1)),
    class_a_ops_this_month: uploads,
    class_a_ops_limit: config.maxClassAOpsMonthly,
    class_a_used_pct: parseFloat(((uploads / config.maxClassAOpsMonthly) * 100).toFixed(1)),
    limits_enabled: config.enabled,
  }
}
