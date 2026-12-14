import { describe, expect, it } from 'vitest'
import { botMoveSetupKind } from './bot-move-card'

describe('a channel one setup step away', () => {
  it('gets a button only where Orca can connect it', () => {
    expect(botMoveSetupKind('Google Drive is connected on host-a only')).toBe('google')
    expect(botMoveSetupKind('Slack on both')).toBe('connector')
    expect(botMoveSetupKind('SSH: no key for host-b yet')).toBe('ssh')
    expect(botMoveSetupKind('Tailscale file sending is off')).toBe('tailscale')
    expect(botMoveSetupKind('a shared folder both mount')).toBe('folder')
    expect(botMoveSetupKind('USB stick')).toBe('other')
    expect(botMoveSetupKind('Copy using a USB drive')).toBe('other')
    expect(botMoveSetupKind('Mount a network drive')).toBe('folder')
  })
})
