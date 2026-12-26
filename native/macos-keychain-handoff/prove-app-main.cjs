// The app.asar of prove-handoff.ts: the real start code of a profile's serve, then one saved login.
const { app, safeStorage } = require('electron')
const { existsSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const { PROOF_GUARD, PROOF_KEYCHAIN, PROOF_SEALED } = process.env
if (require(PROOF_GUARD).guard() !== PROOF_KEYCHAIN) {
  console.log('NOT THE PROOF KEYCHAIN')
  process.exit(70)
}
app.setName('orca-proof')

async function useLogin() {
  try {
    if (process.argv.includes('--late')) {
      const data = app.getPath('userData')
      writeFileSync(join(data, 'holding'), '')
      while (!existsSync(join(data, 'go'))) {
        await new Promise((done) => setTimeout(done, 50))
      }
      const saved = readFileSync(PROOF_SEALED)
      const { result } = await safeStorage.decryptStringAsync(saved)
      console.log(`${result}${result === safeStorage.decryptString(saved) ? ' twice' : ''}`)
      app.exit(0)
      return
    }
    if (process.argv.includes('--idle')) {
      console.log('idle')
    } else if (existsSync(PROOF_SEALED)) {
      console.log(safeStorage.decryptString(readFileSync(PROOF_SEALED)))
    } else {
      writeFileSync(PROOF_SEALED, safeStorage.encryptString('saved login 42'))
      console.log('sealed')
    }
  } catch (error) {
    console.log(`NO KEY: ${error.message}`)
  }
  app.exit(0)
}

// Null: the start code says why, and exits.
if (
  !process.argv.includes('--gate') ||
  require('./refresh.cjs').prepareProfileApp(app.getPath('userData'), true) !== null
) {
  app.whenReady().then(useLogin)
}
