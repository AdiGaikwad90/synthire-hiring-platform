import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

/** The frontend's root folder, for tests that read source files. */
export const ROOT = fileURLToPath(new URL('..', import.meta.url))

/** Every `.tsx` file under `dir` (relative to the frontend root), as paths relative to the root. */
export function sourceFiles(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return entry.name.endsWith('.tsx') ? [path] : []
  })
}
