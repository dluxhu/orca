// Every step of the export and import windows, answered without a runtime.
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { Bot } from '../../../../../shared/bot-types'
import { BotSidebarNewMenu } from '../BotSidebarNewMenu'
import { BotExportDialog } from './BotExportDialog'
import { BotImportFileDialog } from './BotImportFileDialog'

const atlas: Bot = {
  id: 'bot-atlas',
  name: 'Atlas',
  hostId: 'local',
  folder: 'atlas',
  folderWorkspaceId: 'fw-atlas',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: false, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  skillProjects: [],
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}
const report = {
  bot: { id: null, name: 'Atlas', agent: 'claude', folder: null },
  dryRun: true,
  source: 'Studio Mac',
  exportedAt: '2026-12-24T17:00:00.000Z',
  files: 148,
  chats: 12,
  openItems: 7,
  closedItems: 63,
  workRecords: 40,
  automations: ['Morning brief', 'Weekly report', 'Inbox check'],
  signInAgain: ['Google', 'Slack', 'Tool "sentry"'],
  leftOut: [
    'Workspace projects/website',
    'Automation "On new pull request": it runs on events, make it again'
  ],
  secretLines: ['notes/setup.md:14']
}
const plainReport = {
  dryRun: true,
  bot: { id: null, name: 'Atlas', agent: 'claude', folder: null },
  migrated: {
    files: 21,
    skills: [],
    memoryFiles: 6,
    tools: [],
    automations: [{}, {}],
    items: [{}]
  },
  skipped: [
    { kind: 'automation', name: 'On new pull request', reason: 'event-triggered automation' }
  ],
  secretsRequired: [{ target: 'sentry', names: ['SENTRY_TOKEN'] }],
  warnings: []
}

type Answers = Record<string, unknown>
const EXPORTS = '/Users/owner/Exports'

const REFUSALS: Record<string, string> = {
  'bots.export.full': 'Atlas is in the middle of a turn; try again once it ends.',
  'bots.import.full':
    'The file did not open: the key is wrong, or the file is damaged or was changed. Nothing was imported.'
}

function stub(answers: Answers, picked = `${EXPORTS}/Atlas 2026-12-24 120000.orcabot`): void {
  stubBots([atlas], undefined, { results: answers })
  const { call } = window.api.runtime
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    call: async (request: Parameters<typeof call>[0]) =>
      request.method in REFUSALS && !(request.method in answers)
        ? { ok: false, error: { code: 'runtime_error', message: REFUSALS[request.method] } }
        : call(request)
  })
  Reflect.set(window.api, 'shell', {
    ...window.api.shell,
    pickDirectory: async () => EXPORTS,
    pickAttachment: async () => picked
  })
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 150))
async function press(label: string): Promise<void> {
  const button = Array.from(document.querySelectorAll('button')).find((entry) =>
    entry.textContent?.includes(label)
  )
  button?.click()
  await settle()
}
async function type(selector: string, value: string): Promise<void> {
  const input = document.querySelector<HTMLInputElement>(selector)
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
  input?.dispatchEvent(new Event('input', { bubbles: true }))
  await settle()
}

const exporting = (answers: Answers, interact?: () => Promise<void>) =>
  defineFixture({
    width: 640,
    setup: () => stub(answers),
    render: () => <BotExportDialog bot={atlas} onClose={() => {}} />,
    ...(interact ? { interact } : {})
  })
const importing = (answers: Answers, interact?: () => Promise<void>, picked?: string) =>
  defineFixture({
    width: 640,
    setup: () => stub(answers, picked),
    render: () => <BotImportFileDialog />,
    ...(interact ? { interact } : {})
  })

/** New bot's menu, open. */
export const menu = defineFixture({
  width: 320,
  render: () => (
    <BotSidebarNewMenu
      open
      onOpenChange={() => {}}
      canCreateGroup
      onNewBot={() => {}}
      onImport={() => {}}
      onNewGroup={() => {}}
    />
  )
})

const never = new Promise(() => {})
const fullExport = {
  'bots.export.full': {
    path: `${EXPORTS}/Atlas 2026-12-24 120000.orcabot`,
    bytes: 1,
    key: 'EXAMPLE-ONLY-not-a-real-key-0000000000000000',
    report
  }
}

export const exportChoose = exporting({})
export const exportWorking = {
  ...exporting({}, () => press('Export to')),
  setup: () => {
    stub({})
    Reflect.set(window.api, 'runtime', { ...window.api.runtime, call: () => never })
  }
}
export const exportDoneFull = exporting(fullExport, () => press('Export to'))
export const exportDonePlain = exporting(
  {
    'bots.export.file': {
      path: `${EXPORTS}/Atlas 2026-12-24 120000.json`,
      files: 21,
      openItems: 7,
      automations: 3,
      signInAgain: ['sentry: SENTRY_TOKEN'],
      leftOut: []
    }
  },
  async () => {
    document.querySelectorAll<HTMLButtonElement>('[role=radio]')[1]?.click()
    await settle()
    await press('Export to')
  }
)
export const exportFailed = exporting({}, () => press('Export to'))

const full = { 'bots.import.look': { full: true }, 'bots.import.full': { report } }
export const importChoose = importing(full)
export const importKey = importing(full, () => press('Choose file'))
export const importPreviewFull = importing(full, async () => {
  await press('Choose file')
  await type('input[type=password]', 'EXAMPLE')
  await press('Preview')
})
export const importWrongKey = importing({ 'bots.import.look': { full: true } }, async () => {
  await press('Choose file')
  await type('input[type=password]', 'EXAMPLE')
  await press('Preview')
})
export const importPreviewPlain = importing(
  { 'bots.import.look': { full: false }, 'bots.import.file': { report: plainReport } },
  () => press('Choose file'),
  `${EXPORTS}/atlas.json`
)
