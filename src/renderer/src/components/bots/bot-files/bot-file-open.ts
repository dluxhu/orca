import { appStoreActions } from '@/store/actions'

/** Opens New bot → From an exported file. */
export function openBotFileImport(): void {
  appStoreActions.openModal('bot-import-file')
}
