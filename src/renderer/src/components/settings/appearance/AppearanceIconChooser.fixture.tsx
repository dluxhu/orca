// Settings > Appearance > App icon on macOS: the same chooser as the Profile Manager.
import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { AppIconId } from '../../../../../shared/app-lifecycle/identity/app-icon'
import type { OwnAppProfile } from '../../../../../shared/app-profiles/app-profile-rules'
import { fixturePreview, waitForPreview } from '../../../component-fixtures/fixture-icon-preview'
import { AppIconSetting } from './AppearanceIconChooser'

const own: OwnAppProfile = {
  id: 'default',
  name: 'Default',
  enabled: false,
  port: 6768,
  otherPorts: [],
  defaultPort: 6768,
  serverRuns: false,
  keepRunning: null,
  openAtLogin: false,
  userDataPath: '/data/default',
  icon: { kind: 'badge', text: 'D', style: 'sticker', color: '#dc2626' }
}

function Setting(props: { first: AppIconId }): React.JSX.Element {
  const [value, setValue] = useState(props.first)
  return (
    <div className="p-6">
      <AppIconSetting value={value} onChange={setValue} />
    </div>
  )
}

const stub = (profile: OwnAppProfile) => (): void => {
  Object.assign(window.api, {
    appProfiles: {
      ...window.api.appProfiles,
      getOwnProfile: async () => profile,
      ownIconPreview: fixturePreview,
      chooseOwnIconFile: async () => '/Users/me/base.png',
      setOwnIcon: async () => ({ ok: true, result: {} })
    }
  })
}

export const defaultAppWithBadge = defineFixture({
  interact: waitForPreview,
  width: 784,
  setup: stub(own),
  render: () => <Setting first="classic" />
})

export const profileWithoutBadge = defineFixture({
  interact: waitForPreview,
  width: 784,
  setup: stub({ ...own, id: 'work', name: 'Work', icon: { kind: 'none', base: 'blue' } }),
  render: () => <Setting first="classic" />
})
