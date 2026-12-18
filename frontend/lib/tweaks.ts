/**
 * Theme and density, kept in the browser's localStorage (SYN-151). The controls
 * are `TweaksMenu` in `components/shared/Tweaks.tsx`.
 */
export const TWEAKS_KEY = 'synthire-tweaks'

const THEMES = ['dark', 'light'] as const
const DENSITIES = ['comfortable', 'compact'] as const

export interface Tweaks {
  theme: (typeof THEMES)[number]
  density: (typeof DENSITIES)[number]
}

export const DEFAULT_TWEAKS: Tweaks = { theme: 'dark', density: 'comfortable' }

/**
 * The settings in a stored text. Only an option that exists is taken: the value
 * goes into an attribute that the style sheet reads, and anything can be in
 * localStorage. A text that is not the settings gives the defaults.
 */
export function parseTweaks(raw: string | null): Tweaks {
  let stored: { theme?: unknown; density?: unknown } | null
  try {
    stored = JSON.parse(raw || '{}')
  } catch {
    return DEFAULT_TWEAKS
  }
  const one = <T extends string>(options: readonly T[], value: unknown, fallback: T): T =>
    options.find((o) => o === value) ?? fallback
  return {
    theme: one(THEMES, stored?.theme, DEFAULT_TWEAKS.theme),
    density: one(DENSITIES, stored?.density, DEFAULT_TWEAKS.density),
  }
}
