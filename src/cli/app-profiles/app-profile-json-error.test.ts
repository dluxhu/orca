import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it('reports a --profile error as JSON when the command asks for JSON', async () => {
  vi.stubEnv('ORCA_PROFILE', undefined)
  vi.stubEnv('ORCA_PROFILES_ROOT', '/nonexistent-orca-profiles-root')
  const lines: string[] = []
  vi.spyOn(console, 'log').mockImplementation((line: string) => lines.push(line))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { main } = await import('../index.js')
  await main(['--profile', 'missing', 'host', 'list', '--json'], '/')
  process.exitCode = 0
  expect(JSON.parse(lines.join('\n'))).toMatchObject({ ok: false })
})
