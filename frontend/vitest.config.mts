import path from 'node:path'
import { defineConfig } from 'vitest/config'

/**
 * Frontend logic tests only — NO component rendering.
 *
 * Per TESTING.md tier D, .tsx components are exempt: they need a DOM harness
 * that costs more than it returns while typecheck plus the manual browser pass
 * cover them. What IS tested here is the logic bugs hide in: the API client's
 * 401-refresh coalescing, token storage, middleware route gating, and the
 * shared formatters.
 */
export default defineConfig({
  resolve: { alias: { '@': path.resolve(__dirname, '.') } },
  test: {
    name: 'frontend-logic',
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text-summary'],
      include: ['lib/**/*.ts', 'middleware.ts'],
      exclude: ['lib/icons.tsx', 'lib/types.ts'],
      // Measured floors, not aspirations — see TESTING.md §2. Ratchet up only.
      // lib/api.ts is partly covered: apiFetch's auth paths are exhaustive, but
      // the ~40 typed endpoint wrappers below it are thin fetch delegates that
      // a test would only restate.
      thresholds: {
        'lib/utils.ts': { statements: 100, branches: 95, functions: 100, lines: 100 },
        'middleware.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
        'lib/auth.ts': { statements: 80, branches: 55, functions: 100, lines: 100 },
        'lib/api.ts': { statements: 45, branches: 40, functions: 18, lines: 45 },
        'lib/scoring.ts': { statements: 100, branches: 86, functions: 100, lines: 100 },
        'lib/upload-status.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
        'lib/stages.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
        'lib/candidate-display.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
        'lib/failed-upload.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
        'lib/invitation.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
        'lib/paging.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
        'lib/insights.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
        'lib/job-labels.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
        'lib/job-form.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
        'lib/rounds.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
        'lib/interview-notes.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
        'lib/interviewer.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
        'lib/meeting-link.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
        'lib/jd-file.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
        'lib/education.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
        'lib/tweaks.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
        'lib/resume-file.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
        // SYN-159. The library draws no text in this suite's DOM, so a stand-in for it gives the
        // lines after the drawing something to work on. The one branch left is a style with no text.
        'lib/docx-frame.ts': { statements: 100, branches: 97, functions: 100, lines: 100 },
        // SYN-095. report-browser.ts: the filters are exhaustive; the rest is the
        // SDK's init and two one-line calls, checked in the running app.
        'lib/sentry.ts': { statements: 100, branches: 88, functions: 100, lines: 100 },
        'lib/report-server.ts': { statements: 88, branches: 74, functions: 100, lines: 93 },
        'lib/report-browser.ts': { statements: 64, branches: 55, functions: 50, lines: 65 },
      },
    },
  },
})
