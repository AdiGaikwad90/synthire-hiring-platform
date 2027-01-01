import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * SYN-099, SYN-100, SYN-103. These are `.tsx` components (Tier D, no DOM in
 * this suite), so the tests read the source — like no-dead-controls.test.ts.
 * They fail if the fix is removed; they cannot prove how a screen reader
 * speaks the result (that was checked in the browser).
 */
const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')

describe('SYN-099 — deleting an interview round asks first', () => {
  const settings = read('components/(recruiter)/Settings.tsx')

  it('the trash button opens a confirmation, it does not delete', () => {
    const trash = settings.match(/label=\{`Delete \$\{r\.name\}`\}[^>]*onClick=\{([^}]*\})/)
    expect(trash, 'the round delete button').not.toBeNull()
    expect(trash![1]).not.toMatch(/remove\(|deleteType\.mutate/)
  })

  it('the delete runs from a ConfirmDialog that says what happens to scheduled interviews', () => {
    expect(settings).toMatch(/<ConfirmDialog[\s\S]*?deleteType\.mutate/)
    expect(settings).toMatch(/no longer name a round/)
  })
})

describe('SYN-130 — withdrawing an invitation asks first', () => {
  const team = read('components/(recruiter)/TeamSettings.tsx')

  it('the Withdraw button of a row opens a confirmation, it does not withdraw', () => {
    // The handler of the button whose text is "Withdraw": from its onClick to its end, without another button between.
    const button = team.match(/onClick=\{((?:(?!<\/Button>)[\s\S])*)\}>Withdraw<\/Button>/)
    expect(button, 'the Withdraw button of a row').not.toBeNull()
    expect(button![1]).toContain('setWithdrawing(inv)')
    expect(button![1]).not.toMatch(/revoke\.mutate|withdraw\(/)
  })

  it('the withdrawal runs from a ConfirmDialog that names the address and says what happens to the link', () => {
    expect(team).toMatch(/<ConfirmDialog[\s\S]*?onConfirm=\{withdraw\}/)
    expect(team).toContain('title={`Withdraw the invitation for ${withdrawing?.email ?? ""}?`}')
    expect(team).toMatch(/The link in the invitation email stops working/)
    // The server's refusal shows in the dialog, and the dialog cannot close while the request runs.
    expect(team).toMatch(/<ConfirmDialog[\s\S]*?pending=\{revoke\.isPending\}[\s\S]*?error=\{withdrawError\}/)
  })

  // The first claims audit changed each of these and no test saw it. They fix the exact
  // text: a rewrite that keeps the behaviour must change them with the code.
  it('only the confirm button sends, and it sends the invitation that was clicked', () => {
    // `withdraw` is named twice: where it is made, and as the dialog's onConfirm. Nothing else calls it.
    // (`act.withdraw`, the permission of the row's button, is a property, not this function.)
    expect(team.match(/(?<!\.)\bwithdraw\b/g)).toHaveLength(2)
    expect(team).toContain('onClick={() => { setWithdrawError(null); setWithdrawing(inv); }}>Withdraw</Button>')
    expect(team).toContain('const { id, email: address } = withdrawing;')
    expect(team).toContain('revoke.mutate(id, guardedBy(withdrawingNow, {')
    // The hook that reads the team again after the answer (`useTeam.ts`).
    expect(team).toContain('const revoke = useRevokeInvitation();')
  })

  it('a withdrawal that worked closes the dialog and names the address; a refusal stays in the dialog', () => {
    expect(team).toContain('onSuccess: () => { toast({ message: `The invitation for ${address} was withdrawn.`, variant: "info" }); setWithdrawing(null); },')
    expect(team).toContain('onError: (err) => setWithdrawError(apiErrorMessage(err, "The invitation could not be withdrawn.")),')
    // Closed in two places only: after a withdrawal that worked, and by the dialog's own close.
    expect(team.match(/setWithdrawing\(null\)/g)).toHaveLength(2)
  })

  it('the dialog is open only for a clicked invitation, closes on "Keep it", and names its two buttons', () => {
    expect(team).toContain('open={!!withdrawing}')
    expect(team).toContain('onClose={() => setWithdrawing(null)}')
    expect(team).toContain('confirmLabel="Withdraw invitation"')
    expect(team).toContain('cancelLabel="Keep it"')
  })

  // The second claims audit changed each of these and no test saw it: a row's
  // button that is off or hidden, a dialog that is drawn only sometimes, a
  // sentence added to it, a retry that keeps the old error, the ref under a
  // second name.
  // SYN-166: shown when lib/team.ts's invitationActions allows it for the invitation's role.
  it('each pending invitation has the Withdraw button, on, after Send again, when the viewer may withdraw it', () => {
    expect(team).toContain(
      '{act.sendAgain && <Button variant="secondary" size="sm" disabled={invite.isPending} onClick={() => send(inv.email, inv.role, true)}>Send again</Button>}\n' +
      '                  {act.withdraw && <Button variant="ghost" size="sm" onClick={() => { setWithdrawError(null); setWithdrawing(inv); }}>Withdraw</Button>}\n' +
      '                </div>\n',
    )
  })

  it('the dialog is always part of the page, and these are all its lines', () => {
    expect(team).toContain(
      '      <ConfirmDialog\n' +
      '        open={!!withdrawing}\n' +
      '        title={`Withdraw the invitation for ${withdrawing?.email ?? ""}?`}\n' +
      '        confirmLabel="Withdraw invitation"\n' +
      '        cancelLabel="Keep it"\n' +
      '        pending={revoke.isPending}\n' +
      '        error={withdrawError}\n' +
      '        onClose={() => setWithdrawing(null)}\n' +
      '        onConfirm={withdraw}\n' +
      '      >\n' +
      '        The link in the invitation email stops working. You can invite this address again later.\n' +
      '      </ConfirmDialog>\n' +
      '    </div>\n',
    )
  })

  it('each try starts with no error, and the ref has one name', () => {
    expect(team).toContain('    withdrawingNow.current = true;\n    setWithdrawError(null);\n    const { id, email: address } = withdrawing;\n')
    // Made, checked, set, and given to guardedBy(): nothing else holds it.
    expect(team.match(/withdrawingNow/g)).toHaveLength(4)
  })
})

describe('SYN-100 — dialogs and icon buttons for screen readers and keyboards', () => {
  const modal = read('components/ui/modal.tsx')

  it('a dialog is announced as a modal dialog, named by its title', () => {
    expect(modal).toMatch(/role="dialog"/)
    expect(modal).toMatch(/aria-modal="true"/)
    expect(modal).toMatch(/aria-labelledby=/)
  })

  it('focus moves into the dialog when it opens, and back when it closes', () => {
    expect(modal).toMatch(/\.focus\(\)/)
    expect(modal).toMatch(/document\.activeElement/)
  })

  it('the resume zoom buttons say what they do', () => {
    const detail = read('components/(recruiter)/CandidateDetail.tsx')
    expect(detail).toMatch(/<IconButton [^\n]*label="Zoom out"/)
    expect(detail).toMatch(/<IconButton [^\n]*label="Zoom in"/)
  })

  it('every raw tsIconBtn button has an aria-label (IconButton requires one)', () => {
    let count = 0
    const files = readdirSync(join(__dirname, '..', 'components'), { recursive: true, encoding: 'utf8' })
      .filter(f => f.endsWith('.tsx'))
    for (const f of files) {
      // A whole opening tag, across lines; `=>` inside a handler does not end it.
      const tags = (read(join('components', f)).match(/<button\b(?:=>|[^>])*>/g) ?? []).filter(t => t.includes('tsIconBtn'))
      for (const tag of tags) expect(tag, `${f}: ${tag}`).toMatch(/aria-label=/)
      count += tags.length
    }
    expect(count, 'the scan finds the raw icon buttons (7 on 2026-12-12)').toBeGreaterThanOrEqual(7)
  })
})

describe('SYN-103 — the dashboard does not say "Welcome back" to a first visit', () => {
  it('the greeting makes no claim about earlier visits', () => {
    expect(read('components/(recruiter)/Dashboard.tsx')).not.toMatch(/Welcome back/)
  })
})

// SYN-164: an empty dropdown drew its placeholder ("Hour") in the colour of a
// chosen value, so the schedule form looked filled with no hour picked.
describe('an empty dropdown looks empty', () => {
  const select = read('components/ui/select.tsx')
  const css = read('app/globals.css')
  const modal = read('components/(recruiter)/ScheduleModal.tsx')

  it('Select marks a placeholder that is showing, and the style sheet mutes it', () => {
    expect(select).toMatch(/data-empty=\{placeholder && \(value \?\? ""\) === "" \? "" : undefined\}/)
    expect(css).toMatch(/\.tsField-select select\[data-empty\]\s*\{\s*color: var\(--muted\);/)
  })

  it('the hour of the schedule form asks to be picked, and the footer gives the reason', () => {
    expect(modal).toContain('placeholder="Pick hour"')
    expect(modal).not.toContain('placeholder="Hour"')
    expect(modal).toMatch(/id="schedule-blocker"/)
    expect(modal).toMatch(/aria-describedby=\{blocker \? "schedule-blocker" : undefined\}/)
  })
})
