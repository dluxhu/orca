// Usage: node restamp-dmg.mjs <dmg> <latest-mac.yml>
// Stapling the notary ticket changes the dmg after electron-builder wrote its blockmap and its
// sha512 and size in latest-mac.yml. This writes the blockmap again, with electron-builder's own
// code, and puts the new sha512 and size into the dmg's entry of latest-mac.yml.
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join } from 'node:path'

const [dmg, yml] = process.argv.slice(2)
if (!dmg || !yml) {
  console.error('usage: node restamp-dmg.mjs <dmg> <latest-mac.yml>')
  process.exit(64)
}
// app-builder-lib is electron-builder's dependency, resolved from the worktree that built the dmg.
const builder = realpathSync(join(dirname(yml), '..', 'node_modules', 'electron-builder'))
const { buildBlockMap } = createRequire(join(builder, 'package.json'))(
  join(dirname(builder), 'app-builder-lib', 'out', 'targets', 'blockmap', 'blockmap.js')
)
const { sha512, size } = await buildBlockMap(dmg, 'gzip', `${dmg}.blockmap`)
const name = basename(dmg).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const entry = new RegExp(`(- url: ${name}\\n\\s+sha512: )\\S+(\\n\\s+size: )\\d+`)
const text = readFileSync(yml, 'utf8')
if (!entry.test(text)) {
  console.error(`no entry for ${basename(dmg)} in ${yml}`)
  process.exit(1)
}
writeFileSync(yml, text.replace(entry, `$1${sha512}$2${size}`))
console.log(`restamped ${basename(dmg)}: size ${size}`)
