import type { Env } from '../../types/bindings'
import { assertUploadAllowed, recordUpload, recordDeletion, type R2LimitConfig } from './r2-limits'
import { isGuardrailEnabled } from '../../utils/env'

export function buildR2LimitConfig(env: Env): R2LimitConfig {
  return {
    enabled: isGuardrailEnabled(env.R2_LIMITS_ENABLED),
    maxStorageBytes: parseInt(env.R2_MAX_STORAGE_BYTES ?? '10737418240', 10),
    maxClassAOpsMonthly: parseInt(env.R2_MAX_CLASS_A_OPS_MONTHLY ?? '900000', 10),
  }
}

// Class A operation (PutObject) — $4.50/million, 1M free/month
export async function uploadToR2(
  env: Env,
  key: string,
  data: ArrayBuffer,
  contentType: string
): Promise<string> {
  const config = buildR2LimitConfig(env)
  await assertUploadAllowed(env.DB, env.KV_CACHE, config, data.byteLength)

  await env.RESUME_BUCKET.put(key, data, { httpMetadata: { contentType } })

  // Record after successful put — counts only real R2 operations
  await recordUpload(env.DB, env.KV_CACHE, data.byteLength)
  return key
}

// Class B operation (GetObject) — 10M free/month. Not counted and not limited:
// a count would cost a write for each file view (SYN-135, see r2-limits.ts).
export async function getFromR2(
  env: Env,
  key: string
): Promise<R2ObjectBody | null> {
  return env.RESUME_BUCKET.get(key)
}

// DeleteObject is free. The size read before it (HeadObject) is one Class B operation.
export async function deleteFromR2(env: Env, key: string): Promise<void> {
  // The bucket knows the file's size (a Class B read), so no note of it is kept at upload time.
  const stored = await env.RESUME_BUCKET.head(key)
  await env.RESUME_BUCKET.delete(key)
  // Last on purpose. If this fails, a retry finds no file and subtracts nothing:
  // the total stays too high by this file, which is the safe side of the limit.
  if (stored) await recordDeletion(env.DB, env.KV_CACHE, stored.size)
}

export function r2Key(
  companyId: string,
  jobId: string,
  candidateId: string,
  ext: string
): string {
  return `resumes/${companyId}/${jobId}/${candidateId}.${ext}`
}
