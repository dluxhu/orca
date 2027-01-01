// Profile icons: a base icon with an optional badge, or an uploaded icon, written as .icns.
// See docs/fork/profiles-design.md, section 8. The CLI runs it; electron-vite does not keep
// src/main modules for the CLI.
import { runProcessSync } from '@orca/process-host'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { ICON_STYLES, renderBadgedIcon, type IconStyle } from '../../shared/icon-badger/badger'
import type { Img } from '../../shared/icon-badger/raster'
import { decodePng, encodePng, largestIcnsPng, writeIcns } from './app-profile-icns'
import { markAlpha, menuBarPng } from './app-profile-menu-bar'
import {
  APP_PROFILE_BADGE_COLOR,
  APP_PROFILE_BADGE_FILE,
  APP_PROFILE_ICON_FILE,
  readPlistString,
  type AppProfileIcon
} from '../../shared/app-profiles/app-profile-paths'
import {
  APP_PROFILE_BASE_FILE,
  APP_PROFILE_MENU_BAR_FILE
} from '../../shared/app-profiles/app-profile-icon-files'
import {
  defaultBadge,
  isBuiltInIconBase,
  nextBadgeText,
  type AppProfileIconSource
} from '../../shared/app-profiles/app-profile-rules'

export { defaultBadge, nextBadgeText, type AppProfileIconSource }

type RunTool = (program: string, args: string[]) => string

const runTool: RunTool = (program, args) => {
  const result = runProcessSync({ program, args, timeoutMs: null, maxOutputBytes: 64 << 20 })
  if (result.code !== 0) {
    throw new Error(
      `${program} failed: ${result.stderr.trim() || `exit ${result.code ?? result.signal}`}`
    )
  }
  return result.stdout
}

/** A badge source without text gets the default badge of the profile name. */
export function withNameBadge(
  source: AppProfileIconSource,
  name: string,
  icons: readonly (AppProfileIcon | undefined)[]
): AppProfileIconSource {
  if (source.kind !== 'badge' || source.text !== undefined) {
    return source
  }
  const badge = defaultBadge(name, icons)
  return { ...source, text: badge.text, color: source.color ?? badge.color }
}

export function isIconStyle(value: string): value is IconStyle {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: includes only compares; a wider element type is safe.
  return (ICON_STYLES as readonly string[]).includes(value)
}

/**
 * The icon of the `--icon-badge`, `--icon-style`, `--icon-color`, `--icon-image`, `--icon-file`,
 * `--icon-base` and `--no-badge` flags. `value` gives '' for `--no-badge`, which has no value.
 */
export function appProfileIconSourceFromFlags(
  value: (flag: string) => string | undefined
): AppProfileIconSource | undefined {
  const text = value('--icon-badge')
  const style = value('--icon-style')
  const image = value('--icon-image')
  const file = value('--icon-file')
  const color = value('--icon-color')?.toLowerCase()
  const rawBase = value('--icon-base')
  const noBadge = value('--no-badge') !== undefined
  if ([text, image, file, noBadge || undefined].filter((v) => v !== undefined).length > 1) {
    throw new Error('Use only one of --icon-badge, --icon-image, --icon-file and --no-badge.')
  }
  if (rawBase !== undefined && file !== undefined) {
    throw new Error('--icon-base does not apply to --icon-file, which is the whole icon.')
  }
  if (noBadge && (style ?? color) !== undefined) {
    throw new Error('--icon-style and --icon-color need a badge.')
  }
  // A base that is not a built-in id is the path of an image.
  const base = rawBase === undefined || isBuiltInIconBase(rawBase) ? rawBase : resolve(rawBase)
  if (noBadge) {
    if (base !== undefined && !isBuiltInIconBase(base)) {
      return { kind: 'file', path: base }
    }
    return { kind: 'none', base: base ?? 'classic' }
  }
  const withBase = base === undefined ? {} : { base }
  if (style !== undefined && !isIconStyle(style)) {
    throw new Error(`--icon-style must be one of: ${ICON_STYLES.join(', ')}.`)
  }
  if (color !== undefined && !/^#[0-9a-f]{6}$/.test(color)) {
    throw new Error('--icon-color must be #rrggbb, for example #2563eb.')
  }
  if (color !== undefined && text === undefined && (image ?? file) !== undefined) {
    throw new Error('--icon-color applies only to a badge character.')
  }
  if (file !== undefined) {
    if (style !== undefined) {
      throw new Error('--icon-style does not apply to --icon-file.')
    }
    return { kind: 'file', path: resolve(file) }
  }
  if (image !== undefined) {
    return { kind: 'image', path: resolve(image), style, ...withBase }
  }
  if (text !== undefined || style !== undefined || color !== undefined || base !== undefined) {
    return { kind: 'badge', text, style, ...(color ? { color } : {}), ...withBase }
  }
  return undefined
}

const graphemes = (text: string): number =>
  [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].length

// ---------------------------------------------------------------- AppKit rasterizer

// JXA (macOS JavaScript for Automation): draws a text or an image file into a 1024 px sRGB
// bitmap and prints it as base64 PNG. AppKit has the system font, emoji and the SVG, WebP and
// ICNS decoders, so the CLI and the Profile Manager share one path.
const APPKIT_RASTERIZER = `
ObjC.import('AppKit')
function run(argv) {
  const [mode, value, hex] = argv
  const size = 1024
  let rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, size, size, 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0)
  rep = rep.bitmapImageRepByRetaggingWithColorSpace($.NSColorSpace.sRGBColorSpace)
  $.NSGraphicsContext.saveGraphicsState
  const context = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep)
  context.imageInterpolation = $.NSImageInterpolationHigh
  $.NSGraphicsContext.setCurrentContext(context)
  if (mode === 'text') {
    const font = $.NSFont.systemFontOfSizeWeight(700, $.NSFontWeightHeavy)
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    const color = $.NSColor.colorWithSRGBRedGreenBlueAlpha(r, g, b, 1)
    const attrs = $({ NSFont: font, NSColor: color })
    const text = $(value)
    const box = text.sizeWithAttributes(attrs)
    text.drawAtPointWithAttributes($.NSMakePoint((size - box.width) / 2, (size - box.height) / 2), attrs)
  } else {
    const image = $.NSImage.alloc.initWithContentsOfFile(value)
    if (image.isNil()) throw new Error('Cannot read the image ' + value)
    const w = image.size.width
    const h = image.size.height
    const scale = size / Math.max(w, h)
    image.drawInRectFromRectOperationFraction($.NSMakeRect((size - w * scale) / 2, (size - h * scale) / 2, w * scale, h * scale), $.NSZeroRect, $.NSCompositingOperationSourceOver, 1)
  }
  $.NSGraphicsContext.restoreGraphicsState
  return rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $()).base64EncodedStringWithOptions(0).js
}
`

/** A 1024 x 1024 RGBA image of a text (the badge character, in `color`) or of an image file. */
export function rasterizeWithAppKit(
  mode: 'text' | 'file',
  value: string,
  run: RunTool = runTool,
  color = APP_PROFILE_BADGE_COLOR
): Img {
  let out: string
  try {
    out = run('/usr/bin/osascript', [
      '-l',
      'JavaScript',
      '-e',
      APPKIT_RASTERIZER,
      mode,
      value,
      color
    ])
  } catch (error) {
    // The tool error holds the whole script; give its stderr only.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the one field read stays unknown and is turned into text.
    const stderr = String((error as { stderr?: unknown }).stderr ?? '').trim()
    const what = mode === 'file' ? `Cannot read the image ${value}` : 'AppKit cannot draw the badge'
    throw new Error(stderr ? `${what}: ${stderr}` : what)
  }
  const png = Buffer.from(out.trim(), 'base64')
  const img = decodePng(png)
  if (!img) {
    throw new Error('AppKit returned an image that Orca cannot read.')
  }
  return img
}

// ---------------------------------------------------------------- profile icon

/** The file name of an app's icon in Contents/Resources, from its Info.plist XML. */
export function appIconFileName(plistXml: string): string {
  const name = readPlistString(plistXml, 'CFBundleIconFile') ?? 'icon.icns'
  return name.endsWith('.icns') ? name : `${name}.icns`
}

/** The default app's own icon at 1024 px. */
export function readAppIcon(appPath: string, run: RunTool = runTool): Img {
  const plist = readFileSync(join(appPath, 'Contents', 'Info.plist'), 'utf8')
  const path = join(appPath, 'Contents', 'Resources', appIconFileName(plist))
  const png = largestIcnsPng(readFileSync(path))
  const img = png && decodePng(png)
  return img && img.width === 1024 ? img : rasterizeWithAppKit('file', path, run)
}

// The macOS files of the built-in app icons (app-icon.ts); electron-builder unpacks resources/.
const BASE_FILES = { watercolor: 'orca-watercolor-mac.png', blue: 'orca-blue.png' } as const

/** The base icon at 1024 px: the default app's own icon, a built-in one or an uploaded image. */
export function readBaseIcon(
  appPath: string,
  base: string | undefined,
  run: RunTool = runTool
): Img {
  if (base === undefined || base === 'classic') {
    return readAppIcon(appPath, run)
  }
  if (base === 'watercolor' || base === 'blue') {
    const resources = join(appPath, 'Contents', 'Resources', 'app.asar.unpacked', 'resources')
    const path = join(resources, 'app-icons', BASE_FILES[base])
    const img = existsSync(path) ? decodePng(readFileSync(path)) : null
    return img && img.width === 1024 ? img : rasterizeWithAppKit('file', path, run)
  }
  if (!existsSync(base)) {
    throw new Error(`No file ${base}`)
  }
  return rasterizeWithAppKit('file', base, run)
}

/** The badge character of a badge source: its own, else the first free one. One visible character. */
function badgeTextOf(
  source: AppProfileIconSource & { kind: 'badge' },
  used: readonly (AppProfileIcon | undefined)[]
): string {
  const text = source.text ?? nextBadgeText(used)
  // One character: a wider badge does not fit under the curl (dock-icon-badger refuses it too).
  if (/^[\p{C}\p{Z}]*$/u.test(text) || graphemes(text) !== 1) {
    throw new Error(`A badge has one visible character: ${JSON.stringify(text)}`)
  }
  return text
}

/** The two inputs of a badged icon at 1024 px: the base icon and the badge image. */
function appProfileIconParts(
  defaultAppPath: string,
  source: AppProfileIconSource & { kind: 'badge' | 'image' },
  used: readonly (AppProfileIcon | undefined)[] = [],
  run: RunTool = runTool
): { base: Img; badge: Img; text: string } {
  if (source.kind === 'image' && !existsSync(source.path)) {
    throw new Error(`No file ${source.path}`)
  }
  // A missing upload is named before the badge is drawn.
  if (source.base !== undefined && !isBuiltInIconBase(source.base) && !existsSync(source.base)) {
    throw new Error(`No file ${source.base}`)
  }
  const text = source.kind === 'badge' ? badgeTextOf(source, used) : ''
  const badge =
    source.kind === 'badge'
      ? rasterizeWithAppKit('text', text, run, source.color)
      : rasterizeWithAppKit('file', source.path, run)
  return { base: readBaseIcon(defaultAppPath, source.base, run), badge, text }
}

/**
 * The .icns of a profile icon, and the registry `icon` field that describes it. `used` holds the
 * icons of the other profiles, for the default badge character.
 */
export function makeAppProfileIcon(
  defaultAppPath: string,
  source: AppProfileIconSource,
  used: readonly (AppProfileIcon | undefined)[] = [],
  run: RunTool = runTool
): {
  icns: Buffer
  icon: AppProfileIcon
  badgePng?: Buffer
  basePng?: Buffer
  menuBarPng?: Buffer
} {
  if (source.kind === 'file') {
    if (!existsSync(source.path)) {
      throw new Error(`No file ${source.path}`)
    }
    const icns =
      extname(source.path).toLowerCase() === '.icns'
        ? readFileSync(source.path)
        : writeIcns(rasterizeWithAppKit('file', source.path, run))
    // The preview and the Dock need a PNG entry.
    const png = icns.toString('latin1', 0, 4) === 'icns' ? largestIcnsPng(icns) : null
    if (!png) {
      throw new Error(`Not an .icns file with a PNG image: ${source.path}`)
    }
    const img = decodePng(png)
    // An own icon: the icon alone, no glyph.
    const menuBar = img ? menuBarPng(defaultAppPath, markAlpha(img, true), false) : undefined
    return { icns, icon: { kind: 'file' }, menuBarPng: menuBar }
  }
  if (source.kind === 'none') {
    // No badge: the base alone, and the default menu-bar glyph (no kept template).
    return { icns: writeIcns(readBaseIcon(defaultAppPath, source.base, run)), icon: source }
  }
  const style = source.style ?? 'ref-match'
  const { base, badge, text } = appProfileIconParts(defaultAppPath, source, used, run)
  const img = renderBadgedIcon(base, badge, style)
  // A character: its shape only. An image: its dark parts.
  const menuBar = menuBarPng(defaultAppPath, markAlpha(badge, source.kind === 'image'))
  // An uploaded base is kept as PNG, so the Edit form and a later change start from it.
  const uploaded = source.base !== undefined && !isBuiltInIconBase(source.base)
  const baseId = uploaded
    ? { base: 'custom' as const }
    : isBuiltInIconBase(source.base) && source.base !== 'classic'
      ? { base: source.base }
      : {}
  const basePng = uploaded ? { basePng: encodePng(base) } : {}
  if (source.kind === 'badge') {
    const color = source.color ? { color: source.color } : {}
    return {
      icns: writeIcns(img),
      icon: { kind: 'badge', text, style, ...color, ...baseId },
      menuBarPng: menuBar,
      ...basePng
    }
  }
  return {
    icns: writeIcns(img),
    icon: { kind: 'image', style, ...baseId },
    badgePng: encodePng(badge),
    menuBarPng: menuBar,
    ...basePng
  }
}

/**
 * Keeps the icon, an uploaded badge or base and the menu-bar template in the profile's userData.
 * The Edit form reads the first three; the app reads the icon and the template. A missing part
 * removes its file.
 */
export function keepProfileIcon(
  userDataPath: string,
  made: { icns?: Buffer; badgePng?: Buffer; basePng?: Buffer; menuBarPng?: Buffer }
): void {
  for (const [name, bytes] of [
    [APP_PROFILE_ICON_FILE, made.icns],
    [APP_PROFILE_BADGE_FILE, made.badgePng],
    [APP_PROFILE_BASE_FILE, made.basePng],
    [APP_PROFILE_MENU_BAR_FILE, made.menuBarPng]
  ] as const) {
    // Kept data can hold a link here; the write must not follow it.
    rmSync(join(userDataPath, name), { force: true })
    if (bytes) {
      writeFileSync(join(userDataPath, name), bytes)
    }
  }
}
