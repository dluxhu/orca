# Orca profiles on macOS: high-level design (orca T #35)

## High-level summary

Orca profiles let one Mac run several Orca apps at the same time, like Chrome profiles: each one
has its own windows, Dock icon, notifications and data. Each profile is a small app in
"~/Applications/Orca Profiles" that Orca makes and signs on the Mac. It uses the code of the
installed Orca, so it always runs the same version and needs no update of its own. Profiles are
fully separate: settings, chats, cookies, keys, integration and agent sign-ins, and network ports.
Only git, SSH, the shell, project folders, and the terminal and computer-use permissions are shared.
A Profile Manager inside the Orca app, opened from the Profiles menu, shows each profile as
Open, Background or Off, creates, edits and removes profiles, and decides which
profile opens `orca:` links. Each profile can run its own background server (`orca serve`) on its
own port (spaced so profiles never collide), and every `orca` command accepts `--profile <id>`. Work starts on the nightly line with a
small prototype that proves that macOS accepts these profile apps.

Status: draft 7. The owner answered every open question (2026-11-20). This is a read-only study. No
code is changed. The UI follows the approved mocks.

**The remaining unknowns (section 10) are settled by the slice-1 prototype, not by more paper review.**

Code references are `path:line` on `upstream-stable` (upstream v1.4.259). "(fork)" means branch
`dlux/fork-setup`. "(nightly)" means branch `nightly/fork-setup`. "Measured" means a check on an
installed fork build (Electron 43.8.7), not a code reference.

**Where it is built** (owner): on the nightly line first (`nightly/profiles`, on top of
`nightly/fork-setup`). The stable line gets it with the first stable release that contains it. All
names come from `FORK_IDENTITY`, so nightly profiles are listed under "Orca Nightly Profiles" and
link to the nightly app, and stable profiles under "Orca Profiles".

## Summary

- A profile is a **thin app bundle**, as Chrome makes for its web-app shims. It has its own
  `Info.plist` (bundle id, name, profile id), icon, main executable, small helper executables and
  Electron helper apps. The large parts (the frameworks, `app.asar` and the other resources) are
  symbolic links into the default Orca app. Orca signs it ad hoc on the Mac. No Developer ID key is
  necessary.
- Each profile gets a separate bundle id, so it gets separate notifications, a separate Dock icon
  and separate Dock badges.
- The thin bundle does not change when the default app updates with the same runtime parts. Its
  ad-hoc signature, and the TCC and Keychain grants that depend on it, stay. After an Electron
  upgrade, Orca rebuilds the thin bundle. Its Keychain key moves to the new build without a prompt
  (section 7, "The Keychain handoff"); macOS can ask for each TCC permission once more.
- Supporting evidence: another Electron app on the owner's Mac already runs a second profile made
  the same way (a thin copy with links and its own data folder). It finds all its parts and runs.
- **Complete isolation** (owner): each profile has its own data, cookies, Keychain key, `~/.orca`
  folder, hook scripts, agent config folders (agent sign-ins) and ports. Git, SSH, the shell and
  project folders stay shared. Two parts share their TCC permissions with the default app: the
  terminal host (owner: option H2) and `Orca Computer Use.app`.
- `orca serve` runs **one server per profile** (owner), on the profile's own port (spaced so
  profiles never collide). Each profile can have its own serve service. On the Electron runtime, a
  profile's serve runs from the profile's own executable, so it has the profile's identity. On the
  `orcad` runtime it keeps the default app's TCC identity (section 6).
- The **Profile Manager** is a small app inside the default app's bundle (owner). It lists, creates,
  edits and removes profiles, and handles `orca:` links.
- If slice 1 shows that macOS or Electron refuses the thin bundle, the only fallback is a full APFS
  clone of the default app (section 1, option a).

## 0. What Orca has today

| Fact                                                                                                                                                                                                                                             | Evidence                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| The single-instance lock and the shared profile lock are per userData.                                                                                                                                                                           | `src/main/startup/profile-startup/single-instance-lock.ts:20-29`, `desktop-profile-instance-lock.ts:22`                     |
| The CLI finds the app through `<userData>/orca-runtime.json` (pid, socket, token).                                                                                                                                                               | `src/shared/runtime-bootstrap.ts:17-23,42-45`, `src/cli/runtime/metadata.ts:11-31`                                          |
| The runtime socket is per userData.                                                                                                                                                                                                              | `src/main/runtime/rpc/server/runtime-rpc-socket-metadata.ts:58-76`                                                          |
| The main process puts its userData in `ORCA_USER_DATA_PATH`. A packaged macOS terminal inherits it, gets the app's `bin` folder first in `PATH`, and does not get `ORCA_CLI_COMMAND`. So `orca` in a terminal of profile X already talks to X.   | `src/main/startup/configure-process.ts:254`, `src/main/ipc/pty/host-env/assembly.ts:295-301`                                |
| `orca open` for another userData starts a second instance of the same bundle (`open -n … --user-data-dir`).                                                                                                                                      | `src/cli/runtime/launch.ts:110-116`                                                                                         |
| The serve service (LaunchAgent) is per userData.                                                                                                                                                                                                 | `src/cli/runtime/serve-service-unit.ts:52-54,68-71`                                                                         |
| Serve refuses a userData that an Orca process already runs.                                                                                                                                                                                      | `src/cli/runtime/serve-electron-preflight.ts:63-77` (message at `:67`)                                                      |
| The desktop app refuses a userData that a serve (`orcad`) holds: "Orca could not start".                                                                                                                                                         | `src/main/startup/main-process-preflight-failure.ts:10-19`, `desktop-profile-instance-lock.ts:22-35`                        |
| The serve LaunchAgent restarts after an unsuccessful exit, at most every 10 s.                                                                                                                                                                   | `src/cli/runtime/serve-service-unit.ts:127-133`                                                                             |
| `orca serve` starts the executable of the app that holds the CLI, with `--user-data-dir` and `--serve`.                                                                                                                                          | `src/cli/runtime/launch.ts:204-231`                                                                                         |
| Electron sets the Keychain Safe Storage name in `PostCreateMainMessageLoop`, after the main script starts. So a synchronous `app.setName()` before `ready` selects the item.                                                                     | Electron `shell/browser/electron_browser_main_parts.cc:646-690`                                                             |
| Each desktop instance has its own WebSocket endpoint, pairing identity and saved fallback port.                                                                                                                                                  | `src/main/runtime/rpc/server/runtime-rpc-lifecycle.ts:135-146`                                                              |
| Upstream has in-app "Orca profiles": several profiles in one userData, one active at a time, UI hidden behind `ORCA_MULTI_PROFILE_UI`.                                                                                                           | `src/main/orca-profiles/profile-storage-paths.ts:11-13,35-49`, `profile-ui-scope.ts:2-3`, `src/shared/orca-profiles.ts:6-7` |
| The fork identity is set at build time. The nightly build changes it with `sed` in the release commit.                                                                                                                                           | `src/shared/fork-identity.ts` (fork, nightly), `config/scripts/fork/build-release.sh:193-206` (nightly)                     |
| The main executable is a 53 KB loader. It imports only `ElectronMain`, `ElectronInitializeICUandStartNode` and `electron::fuses::IsRunAsNodeEnabled` from `@rpath/Electron Framework.framework`, with `LC_RPATH @executable_path/../Frameworks`. | measured (`otool -L`, `otool -l`, `nm -u`)                                                                                  |
| Electron finds its helpers as `Frameworks/Electron Helper*.app`, then `Frameworks/<CFBundleName> Helper*.app`. `process.resourcesPath` is `<main application bundle>/Contents/Resources`.                                                        | measured (Electron 43.8.7)                                                                                                  |
| The asar integrity fuse is off, so Electron does not check `ElectronAsarIntegrity` in `Info.plist`.                                                                                                                                              | measured: fuse bytes `101100011` (position 5, `EnableEmbeddedAsarIntegrityValidation`, is 0)                                |
| The terminal host `Contents/Helpers/Orca Agents.app` has the app's bundle id. Orca copies it per userData and checks the copy against the running app's designated requirement.                                                                  | `src/main/daemon/executable-host/macos/macos-daemon-bundle.ts:79-116` (fork)                                                |

Name clash: upstream's in-app profiles are the "one active profile" model that the ticket rejects.
This design calls ours "app profiles" in code and "Profiles" in the UI. The upstream switcher
stays hidden. Each app profile has its own upstream profile index inside its own userData.

## 1. What a profile app is on disk

| Option                                                                                                                        | Bundle id that macOS sees                                         | Notifications, Dock, badges                                   | Disk                                  | After an update of the default app                                                                         | Verdict                                                         |
| ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| T. **Thin bundle**: own `Info.plist`, icon, executables and helper apps; links to the frameworks and resources; ad-hoc signed | the profile's                                                     | separate                                                      | about 2 MB                            | not changed while the Electron version stays: same signature, grants stay. Rebuilt at an Electron upgrade. | **Recommended** (owner: "do it the Chrome way")                 |
| a. APFS clone of the default app, changed `Info.plist` and icon, signed again                                                 | the profile's                                                     | separate                                                      | about 0 until the default app updates | cloned and signed again at each update: grants are lost each time                                          | The only fallback if slice 1 fails for T                        |
| b. Stub `.app` that starts the Orca executable with `--user-data-dir`                                                         | Orca's: a process belongs to the bundle that holds its executable | shared with the default app                                   | ~100 KB                               | not changed                                                                                                | Rejected: fails the notification requirement                    |
| b0. `open -n` on the same app (what `launch.ts:110-116` does today)                                                           | Orca's                                                            | shared: one settings entry, two Dock tiles with the same icon | 0                                     | not changed                                                                                                | Rejected: same reason                                           |
| c. Chrome's full app-shim model (the shim process owns the Dock tile; the browser process draws the windows into it)          | the shim's                                                        | separate                                                      | small                                 | not changed                                                                                                | Not possible: Electron cannot draw windows into another process |

### How Chrome does it, and what carries over

Chrome makes a small shim bundle for each web app. The shim loads `Google Chrome Framework.framework`
from the installed Chrome. Chrome signs each shim ad hoc on the Mac to give it its own identity
(Chromium feature `kUseAdHocSigningForWebAppShims`; Edge policy `AdHocCodeSigningForPWAsEnabled`
says that without it all web apps share one identity). Chrome's shim finds the framework at run
time. Electron finds `Contents/Frameworks` and `Contents/Resources` from the main bundle. So the Orca
thin bundle puts links at those places. The identity part (a small own bundle, signed ad hoc on the
Mac, not changed at most updates) is the same as Chrome's.

### Layout (option T)

```
~/Applications/Orca Profiles/Orca - Work.app/Contents/
  Info.plist                          own (table below)
  PkgInfo                             copy
  MacOS/<executable>                  copy of the default app's 53 KB main executable
  MacOS/orca-notification-status      copy of the profile variant of the helper (below)
  MacOS/orca-keyboard-layout          copy
  MacOS/orca-process-footprint        copy
  Frameworks/                         real folder
    <name> Helper.app                 copy (232 KB, release signature kept)
    <name> Helper (GPU).app           copy
    <name> Helper (Plugin).app        copy
    <name> Helper (Renderer).app      copy
    Electron Framework.framework      APFS clone (cp -c); a link stops the helpers (section 12, U4)
    Mantle.framework, ReactiveObjC.framework, Squirrel.framework   links, as above
  Resources/icon.icns                 own icon
  Resources/<each other entry>        link -> <default app>/Contents/Resources/<entry>
  _CodeSignature/CodeResources        ad-hoc seal
```

- **No executable is a link.** `codesign --force` on the bundle can follow a link to an executable
  and sign the default app's file. So every executable in `MacOS` is a copy.
- **The Electron helper apps are copies.** A helper that starts through a linked `Frameworks` folder
  resolves its real path into the default app. Chromium then finds the default app as the main
  bundle, takes its bundle id, and builds a Mach port rendezvous name that differs from the browser
  process's name, so renderers probably cannot start (Chromium `electron_library_main.mm:33-35`,
  `main_application_bundle.mm:27-53`, `base_paths_apple.cc:38`, `mach_port_rendezvous_mac.cc:46,155,239`).
  A helper copy inside the profile finds the profile as its main bundle, so the name matches. Its
  `process.resourcesPath` is the profile's `Contents/Resources`, which the links serve.
- **`Resources`** is a real folder, because the icon must be in it. It holds one link for each
  top-level entry of the default app's `Resources` (73 entries today: `app.asar.unpacked`, `bin`,
  the `.lproj` folders, `orcad-template`, `Orca Computer Use.app`, …), except `app.asar`.
- **The loader** (since 1.4.280, Electron 45). Electron 45 reads no asar archive through a link
  (`realpath` and `readlink` of a linked `app.asar` throw EINVAL), so a profile has no `app.asar`.
  Electron then loads `Resources/app`: a fixed `package.json` and `boot.js`. `boot.js` finds the
  default app's real `app.asar` next to the real path of the `app.asar.unpacked` link, sets
  `app.setAppPath`, `app.setVersion` and `app.name` from its `package.json`, as Electron does for an
  app it loads, and runs its main entry. The two files never change, so the seal stays as below.
  Code that needs the default app follows the `app.asar.unpacked` link or the app path, never
  `process.resourcesPath/app.asar`. A refresh rebuilds a bundle that has no loader.
- **The seal.** The links point to fixed paths, so their targets do not change when the default app
  updates. Measured: `CodeResources` records each file link as its target path, and the cdhash was
  the same after the default bundle was replaced. Slice 1 dumps `CodeResources` after signing and
  after an update of the default app, and checks this again for the framework links.

| `Info.plist` key (start from a copy of the default app's file; edit with `plutil`, which reads XML and binary files) | Value                                                                                                   | Why                                                                                                                                                                                                                   |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CFBundleIdentifier`                                                                                                 | `<default appId>.profile.<id>`, with `_` changed to `-`. Example: `com.stablyai.orca.dlux.profile.work` | A bundle id allows only `A-Z a-z 0-9 . -`. The prefix keeps the `com.stablyai.orca.*` checks working (`src/shared/fork-identity.ts:4` (fork)).                                                                        |
| `CFBundleDisplayName`                                                                                                | the profile name                                                                                        |                                                                                                                                                                                                                       |
| `OrcaAppProfileId` (new)                                                                                             | `work`                                                                                                  | The main process reads it at start.                                                                                                                                                                                   |
| `CFBundleURLTypes`                                                                                                   | removed, **from slice 1**                                                                               | Only the Profile Manager dispatches `orca:` links (section 5). A profile that claims the scheme could take the links.                                                                                                 |
| `CFBundleDocumentTypes`                                                                                              | not changed                                                                                             | The default app registers `md`, `markdown`, `mdx`, `csv` and `tsv` as an "Alternate" editor (`config/electron-builder.config.cjs:611-626` (fork)). Each profile shows in "Open With" (owner: "exactly what we want"). |
| `ElectronAsarIntegrity`                                                                                              | removed                                                                                                 | The fuse is off (section 0). The value would be out of date after each update. If upstream turns the fuse on, the plist must carry the hash, and it changes at each update.                                           |
| `CFBundleName`, `CFBundleExecutable`, usage descriptions, `LSEnvironment`, `NSPrincipalClass`                        | not changed                                                                                             | Electron finds `<CFBundleName> Helper*.app` from the bundle name. TCC prompts read the usage descriptions of the profile bundle.                                                                                      |
| `CFBundleShortVersionString`                                                                                         | not changed                                                                                             | It stays the version of creation. Finder shows that version (owner: accepted). `app.getVersion()` is the default app's version: the loader sets it from the real `app.asar`.                                          |

The `.app` file name is the name that Finder and the Dock show.

### What Electron and macOS must accept (slice 1 tests each item)

| Item                                                                                         | Expected or measured                                                                                                                                                                                                     | If it fails                                                                                     |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `codesign` with links that point outside the bundle                                          | Measured: signing passes and `codesign --verify` passes; `codesign --verify --strict` fails. Slice 1 checks that launch, notifications and TCC accept such a bundle on macOS 14, 15 and 26.                              | option a. ("Sign first, then add the links" is not a fallback: then `codesign --verify` fails.) |
| dyld resolves `@executable_path/../Frameworks/Electron Framework.framework` through the link | Measured: yes.                                                                                                                                                                                                           | option a                                                                                        |
| Library validation                                                                           | Measured: a hardened-runtime ad-hoc executable cannot load a framework of another Team ID. So never sign with `--options runtime`. Without the hardened runtime, the ad-hoc main executable loads the release framework. | —                                                                                               |
| Helper processes start and connect (Mach port rendezvous)                                    | Expected with the helper copies above.                                                                                                                                                                                   | option a                                                                                        |
| `process.resourcesPath`                                                                      | `<profile>/Contents/Resources`. Each entry resolves through its link. 164 lines in `src/main` use `resourcesPath`. Slice 1 runs a smoke test: terminal, agent, browser, computer use, `orcad` template, `orca` CLI.      | Fix the code that compares real paths.                                                          |
| The `orca` launcher in `Resources/bin`                                                       | `cd -P` in the launcher resolves the `bin` link, so the CLI runs from the default app. `ORCA_USER_DATA_PATH` still points it to the profile.                                                                             | —                                                                                               |
| Notification helper identity                                                                 | The profile variant reports the profile's notification settings (below).                                                                                                                                                 | Report "unknown" for the profile.                                                               |
| A thin copy with links runs                                                                  | Supporting evidence: another Electron app on the owner's Mac runs a second profile made the same way (a thin copy with links and its own data folder).                                                                   | —                                                                                               |
| Keychain prompt                                                                              | An ad-hoc app that opens an item that a Developer-ID app made can ask for the login password, not only "Always Allow". With per-profile items (section 3) the profile makes its own item. Slice 1 records the prompt.    | Accept the prompt once.                                                                         |

**Notification helper.** `config/scripts/native-build/macos/build-notification-status-macos.mjs:2,25`
(fork) embeds the default app's `CFBundleIdentifier` in `__TEXT,__info_plist`. `codesign -i` changes
the signature identifier but not that embedded section. So the release also builds a profile
variant of `orca-notification-status` with no embedded `Info.plist`. It ships in the default app as
`Contents/Resources/profile-template/orca-notification-status` (it does not run from there; macOS 26
aborts notification helpers that run from `Resources`, `config/electron-builder.config.cjs:665`
(fork)). The profile gets a copy in its own `Contents/MacOS`, signed with `-i <profile bundle id>`.
Slice 1 checks it: turn the profile's notifications off in System Settings; the profile's helper
reports `denied`, and the default app's helper still reports `authorized`.

### Terminal host (`Orca Agents.app`)

The terminal host keeps terminals alive when the app restarts. It is 128 MB: a 116 MB Node
executable in `Contents/MacOS` and about 12 MB of daemon code in `Contents/Resources/daemon`
(`daemon/out/main/daemon-entry.js` and others). The daemon code changes with every release. Its
bundle id is `com.stablyai.orca.dlux`, and it has 10 entitlements (measured).

`materializeMacDaemonBundle` copies the host into a per-userData folder. It verifies the copy with
`codesign --verify --strict -R=<designated requirement of the running app>`
(`src/main/daemon/executable-host/macos/macos-daemon-bundle.ts:103-115` (fork)). In a profile this
fails:

- For an ad-hoc app, `codesign -d -r-` prints `# designated => cdhash H"…"`. The code looks for a
  line that starts with `designated => ` (`:53-71`), so it throws.
- A requirement `cdhash H"…"` of the profile's main executable cannot match another binary.

Then `fallBackToFork` runs (`src/main/daemon/executable-host/macos/macos-daemon-launchd.ts:148-151`
(fork)), and terminals do not survive a restart of the profile.

**Owner decision: H2** ("Ok, let's do it"). The host is not in the profile bundle. Every profile
uses the release host of the default app. Orca makes the per-userData copy from it, and checks the
copy against the host's own Developer ID requirement. Terminals survive a profile restart. The
terminal processes have the default app's TCC identity, so all profiles share the terminal
permissions. Data, keys and `~/.orca` stay isolated, because the host reads them from the
environment of each profile (section 3).

Not selected: H1 (a per-profile copy of the host, signed ad hoc: isolated terminal permissions, but
about 120 MB per profile and new TCC prompts at each release, because the daemon code changes every
release) and H3 (no change: terminals do not survive a profile restart).

**Code changes:**

- `macos-daemon-bundle.ts:83-84` (fork): the source host. In a profile, take
  `<defaultAppPath>/Contents/Helpers/Orca Agents.app` (from the registry or the marker), and call
  `realpath(source)` before `cloneMacTree`. `cloneMacTree` runs `cp -cR`
  (`src/main/filesystem/macos-tree-clone.ts:12-17` (fork)), which copies a link as a link. A "stable
  copy" that is a link would point back into the live default app, and `--verify -R` would follow
  it and pass.
- `macos-daemon-bundle.ts:103-110` (fork): in a profile, check the copy against the source host's own
  requirement (`codesign -d -r-` of the source host), not against the running app's.
- `macos-daemon-launchd.ts:83` (fork): `AssociatedBundleIdentifiers` keeps the default app's id,
  because the host is the release host and its TCC identity is the default app's.

### Changes in the main process

- Before `configureDevUserDataPath` (`src/main/startup/main-process-preflight.ts:204`; the fork pin
  is at `configure-process.ts:223-225` (fork)): find the profile, in every mode (desktop, `--serve`,
  headless `orcad`). Each profile's userData holds a marker file `orca-app-profile.json` with the id
  (written at creation). The marker is necessary because serve and `orcad` can start with
  `--user-data-dir` from another executable. Resolve in this order:
  1. `OrcaAppProfileId` in the app's own `Info.plist`: a profile. Read the marker from
     `~/Library/Application Support/Orca Profiles/<id>/`, or from `--user-data-dir` when it is given.
  2. Else the marker in the `--user-data-dir` folder (or `ORCA_USER_DATA_PATH`): a profile.
  3. Else: not a profile.

  Never read the marker from the default userData: it is not set yet. Stop with an error only when
  both ids exist and differ. With a profile: set userData to
  `~/Library/Application Support/Orca Profiles/<id>`, call `app.setName('orca-<id>')` synchronously
  (the Keychain item, section 3; Electron reads the name later, section 0), and set `ORCA_HOME_DIR`.

- Read the bundle id and name at runtime, not from the build-time `FORK_IDENTITY`, in these places:
  `dev-instance-identity.ts:59-71`, `src/main/ipc/notification-system-settings-link.ts:4-10`,
  `src/main/window/createMainWindow.ts:128`, the renderer title bar (all fork). One helper,
  `runtimeAppIdentity()`, serves them all.
- `src/main/macos-permissions/macos-tcc-prompt-watch.ts:12-21` (fork) has a closed set of bundle
  ids. Change it to a prefix match on `com.stablyai.orca.`, so it accepts each profile and the
  helper ids (`com.stablyai.orca.dlux.helper.*`).
- Turn the updater off in a profile: the gate at `src/main/updater/lifecycle/updater-setup.ts:144` (fork).

## 2. Signing

Owner decision: sign ad hoc on the Mac, as Chrome does. The user needs no Developer ID key.

```sh
for f in orca-notification-status orca-keyboard-layout orca-process-footprint; do
  codesign --force -s - -i <bundle id> "<profile>/Contents/MacOS/$f"
done
codesign --force -s - -i <bundle id> --entitlements <ent> "<profile>"
lsregister -f "<profile>"
```

- `<ent>` is the entitlements of the default app (`codesign -d --entitlements`). All of them are
  allowed in an ad-hoc signature.
- No `--deep`. The Electron helper copies keep their release signatures (unknown U6 has the case
  where they must change). The linked frameworks keep theirs.
- No `--options runtime` (library validation, section 1).
- `lsregister` is the Launch Services tool in `CoreServices.framework`.

**The release signature.** An installed fork build has a Developer ID signature with no hardened
runtime and no notarization (measured: `codesign -dv` shows `flags=0x0`; `spctl` shows "Unnotarized
Developer ID"). The fork's release steps build without `ORCA_MAC_RELEASE` (`docs/fork/PATCHES.md`,
"Release steps"), so `hardenedRuntime` and `notarize` are off (`config/electron-builder.config.cjs:105,645,647`
(fork)). electron-builder signs with an identity that it finds in the keychain of the build
machine, and signs ad hoc when there is none (the same rule for the Computer Use helper:
`:828-832`). Users do not have the key. The thin bundle does not need it.

| Grant                                                                                    | What macOS stores for an ad-hoc app                                                                        | Thin bundle (T)                                                                         | Clone (a)           |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------- |
| TCC (Accessibility, Screen Recording, Automation, Files and Folders, Camera, Microphone) | the cdhash of the main executable. The code directory includes the hashes of `Info.plist` and of the seal. | kept at updates with the same runtime parts (section 7); asked again after a rebuild    | lost at each update |
| Keychain item ("Always Allow")                                                           | the cdhash of the build that made the item                                                                 | kept: after a rebuild the new build makes the item again, with the same key (section 7) | lost at each update |

- **Quarantine and notarization.** Orca writes the bundle itself, so it gets no
  `com.apple.quarantine`. Gatekeeper does not check it, and it needs no notarization.
- **TCC.** Each profile asks once for each service. `Orca Computer Use.app` (linked) keeps its own
  id and grants, and all profiles share it in v1. A later per-profile copy is possible, signed ad
  hoc, as a terminal-host copy would be.
- **App Management (macOS 13 and later).** A change to an app bundle can show "Orca would like to
  modify apps". A rebuild writes a new bundle to a temporary path and swaps it in with a rename.
  Slice 1 tests it.

## 3. Data and isolation

Owner decision: "completely separate cookies, keys, etc. for each profile".

| Item                                                                                                                                                                                        | Where                                                                                                                                                                                                                                                                            | Scope                                                         | Work                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Registry                                                                                                                                                                                    | `~/Library/Application Support/Orca Profiles/profiles.json`                                                                                                                                                                                                                      | all profiles                                                  | new                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Profile userData: settings, chats, terminal daemon, worktree records, browser sessions and cookies, upstream in-app profiles, `orca-runtime.json`, socket, pairing identity, WebSocket port | `~/Library/Application Support/Orca Profiles/<id>/`                                                                                                                                                                                                                              | one profile                                                   | none: all is keyed by userData                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Profile Manager userData (Electron needs one; no runtime data)                                                                                                                              | `~/Library/Application Support/Orca Profiles/.manager/`                                                                                                                                                                                                                          | the Profile Manager                                           | new                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Default profile userData                                                                                                                                                                    | `~/Library/Application Support/orca` (shared with official Orca: fork `docs/fork/PATCHES.md` Part 1)                                                                                                                                                                             | default profile                                               | none                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Keychain Safe Storage item                                                                                                                                                                  | default: "orca Safe Storage". Profile: "orca-<id> Safe Storage"                                                                                                                                                                                                                  | one profile                                                   | pre-ready `app.setName('orca-<id>')` in a profile only. userData is pinned before, so the name does not move it (`dev-instance-identity.ts:16-19` (fork) keeps packaged builds from a pre-ready rename; profiles are the exception).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `~/.orca`: integration credentials (Linear, Jira, Bitbucket, API keys), MiniMax cookies, Claude theme sync, agent hook scripts and their install lock, host terminal policy, keybindings    | default: `~/.orca`. Profile: `<userData>/orca-home`                                                                                                                                                                                                                              | one profile                                                   | an `ORCA_HOME_DIR` override in one helper, used at every site. Searches on `upstream-stable`: `git grep -l -F "join(homedir(), '.orca'" -- src ':!*.test.*'` finds 14 files (for example `src/main/linear/accounts/linear-credential-paths.ts:7-9`, `src/main/credentials/encrypted-api-key-file-store.ts:42-44`, `src/main/agent-hooks/installation/scripts/managed-hook-script-path.ts:6`). Sites that take a `home` parameter: `src/main/agent-hooks/installation/locking/managed-hook-install-lock.ts:52`, `src/main/daemon/admission/host-terminal-policy.ts:27`, `src/main/keybindings/keybinding-file.ts:29`. All literals: `git grep -l -F "'.orca'" -- src ':!*.test.*'` finds 30 files to review (78 with tests). The UI label `~/.orca/keybindings.json` (`src/renderer/src/components/settings/shortcuts/ShortcutsPane.tsx:341`) shows the profile's path. `.orca` paths on remote hosts (SSH, WSL) do not change, on purpose: a remote host has no profile. |
| Hook commands in agent configs                                                                                                                                                              | `"${HOME-}/.orca/agent-hooks/<name>.sh"`: `git grep -n -F '${HOME-}/.orca' -- src ':!*.test.*'` finds `src/main/agent-hooks/installation/commands/runtime-home-hook-command.ts:26,46` and the second Codex form `src/main/codex/hooks/definitions/codex-hook-command-form.ts:23` | one profile                                                   | each command reads `${ORCA_HOME_DIR:-$HOME/.orca}`; profile terminals export `ORCA_HOME_DIR`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Agent configs and sign-ins (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GROK_HOME`)                                                                                                                 | default: the agents' own defaults. Profile: under `<userData>/orca-home/agents/`                                                                                                                                                                                                 | one profile (owner: "that's the whole point of the profiles") | profile terminals export the three variables. Orca already routes Claude config homes (`src/main/claude-accounts/profiles/claude-profile-homes.ts`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Terminal host and its TCC identity                                                                                                                                                          | the default app's release host (H2, section 1)                                                                                                                                                                                                                                   | shared                                                        | slice 1                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Serve and WebSocket port                                                                                                                                                                    | the registry (`port`: 6800, 6832, …), set in the profile editor                                                                                                                                                                                                                  | one profile                                                   | section 4                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Worktree folders                                                                                                                                                                            | where the settings of each profile put them                                                                                                                                                                                                                                      | shared file system; each profile keeps its own records        | none                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Git, SSH, the shell, project folders                                                                                                                                                        | home folder                                                                                                                                                                                                                                                                      | **shared on purpose**                                         | none                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `orca` CLI link                                                                                                                                                                             | the user's PATH                                                                                                                                                                                                                                                                  | one link, from the default app                                | none                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

The profile folders are outside the `orca` folder, so official Orca never sees them.

**New profile.** It starts empty and shows onboarding. At the bottom of the New profile dialog, a
dropdown "Copy settings from:" has the values "No copy" (the default) and the name of each existing
profile, the default profile too (owner). It copies the settings only, not chats, projects,
worktrees, sign-ins or encrypted values. The copy seeds the new profile's state through the same
start path that upstream uses for a new in-app profile (`initializeNewOrcaProfileState`,
`src/main/orca-profiles/storage/new-profile-state.ts:17-40`), with the selected profile's settings
in place of the defaults.

## 4. How profiles know each other

`profiles.json` (paths are absolute in the real file):

```json
{
  "version": 1,
  "defaultAppPath": "/Applications/<default app>.app",
  "defaultPort": 6769,
  "urlHandler": { "mode": "ask" },
  "profiles": [
    {
      "id": "work",
      "name": "Orca - Work",
      "bundleId": "com.stablyai.orca.dlux.profile.work",
      "appPath": "~/Applications/Orca Profiles/Orca - Work.app",
      "userDataPath": "~/Library/Application Support/Orca Profiles/work",
      "icon": { "kind": "badge", "text": "2", "style": "ref-match" },
      "port": 6800,
      "templateKey": "<hash of the parts in section 7>",
      "createdAt": 1763600000000
    }
  ]
}
```

- `urlHandler.mode` is `ask`, or `profile` with a `profileId`. The default profile is implicit,
  with id `default` and the default port 6768 (`DEFAULT_WS_PORT`,
  `src/main/runtime/rpc/server/runtime-rpc-pairing-types.ts:21`). Other `icon.kind` values: `image`
  (an uploaded badge) and `file` (an uploaded full icon).
- **Writers.** The Profile Manager and the local `orca profiles` commands write the file. Each one
  takes a lock file next to it, and writes a temporary file and a rename. The profiles read the file
  and watch it with `fs.watch`.
- **Port** (owner: "a parameter in the profile editor"). Each profile has a saved port for
  `orca serve`. The New profile and Edit dialogs show it, and Settings > General shows it for the
  app's own profile.
  - **Desktop.** The packaged desktop does not use the saved port. It listens on 6768
    (`DEFAULT_WS_PORT`) and, when that port is taken, on a fallback ladder of the next 31 ports
    (`port+1` … `port+31`, without 6769), then a random port
    (`src/main/runtime/rpc/transports/websocket/ws-fallback-port-store.ts`). 6769 is reserved for
    `pnpm dev`. So desktop apps use 6768 to 6799.
  - **Serve.** `orca serve` without `--port` uses the saved port: the profile's `port`, or the
    default app's `defaultPort` (`savedAppPort`, `app-profile-paths.ts`). Without a saved port,
    serve uses 6768 and its ladder, as upstream. A saved port is a pinned port: a taken port stops
    serve with `PinnedPortUnavailableError`. `--port` comes before the saved port.
  - **`defaultPort`** (owner, 2026-11-24): the default app's saved port, optional.
    `orca profiles set-port default --port <n>` writes it. Without it, the default app uses 6768.
  - **Profile ports** start at 6800 and are 32 apart: 6800, 6832, 6864, … The default for a new
    profile is the first value that is 32 or more from every other profile's port and from the
    default app's saved port.
  - **Validation** (`app-profile-rules.ts`, the same in the CLI, the dialogs and Settings): a number
    from 1024 to 65535. Refused: the default app's saved port, and a port less than 32 from another
    profile's port. The default app refuses a port that a profile saves. A warning, not an error:
    a port in 6768 to 6799 (desktop apps can take it first), and a port less than 32 from the
    other side's saved port (a profile from the default app's port, the default app from a
    profile's port).
  - **A change** asks first: "Paired servers will need to be re-paired." (Settings and Edit). The
    port is read-only while a server of the profile runs. `set-port` works while the app runs, and
    moves a Start at login unit to the new port (a loaded job restarts on it).
- **Who owns the runtime.** The process that writes `orca-runtime.json` also writes its `role`
  (`app`, `serve` or `orcad`) and its `userDataPath` (`runtime-rpc-request-admission.ts`). The
  owner check (`readAppProfileRuntime`, `app-profile-list.ts`) reads only that file, the pid and
  launchd. It does not read the command line: a Dock-opened app has no `--user-data-dir`, a Finder
  rename moves the bundle under a running process, orcad has another command, and pids are reused.
  - The pid is alive, and it did not start after the file was written (`ps -o ppid=,etime=`, 2 s
    slack). Else: no owner.
  - The profile's own service: the runtime pid is the service job (`launchctl print`) or a child of
    it, up to 3 levels (the `--supervise` supervisor and its server).
  - Else the role: `serve` or `orcad` is a server; `app`, or no role (a file of an older version),
    is the app. No role never means "stopped", so no edit removes a running app's data.
- **States** (owner). Each row of the list shows one of:
  - "Open" (was "Running"): the profile app owns the runtime, or a server of the profile shows a window (its
    process has a Dock tile, `lsappinfo`);
  - "Background" (was "Running in background"): a server owns it without a window (the profile's own service, another
    launch agent, or a terminal), or the profile's service job runs;
  - "Off" (was "Stopped"): none of these.

  Each row also shows the port: "Running on <live port>" from the runtime file's WebSocket
  transport, with "(saved port <n>)" for a server on another port, or "Port <saved>" when nothing
  runs. The list reads again every 2 s, and at once when the window shows again. One read: one
  `launchctl print` per profile, one runtime file and one `ps` per live runtime (measured: each
  under 10 ms).

- **Edits and the owner.** Rename, remove and set-port refuse a server that the profile's own
  service did not start. Rename and remove refuse the app. Remove stops and uninstalls the
  profile's own service before it moves the data.
- **A profile always runs as its serve** (owner, 2026-11-28 and 2026-12-01: serve as the only
  server, phases 1 and 2). A profile app never serves; it only opens a window in the profile's
  `orca serve`, on the profile's saved port (`openProfileInServe`, `app-profile-serve-start.ts`).
  - A serve holds the profile: a start of the profile app (the Dock, Finder, the Profiles menu, an
    `orca:` forward, `orca open`, "Open" in the Profile Manager) loses the single-instance lock, and
    the serve opens the desktop window in its own process (upstream's second-instance activation,
    which also shows the Dock tile while a window is open). One process and one port, so remote
    clients stay connected.
  - No serve runs: the start starts one and exits. With the LaunchAgent ("Restart service at
    login") the job starts (`launchctl kickstart`, else `bootstrap` for a job that Stop booted
    out); else a supervised `orca --profile <id> serve --supervise --no-pairing` on the saved port,
    logged to the job's log file. A detached shell waits up to 30 s until the serve has written its
    runtime file, then opens the app again (`open -n … --args --orca-profile-serve-started`), and
    that start hands its window request to the serve. When no serve holds the profile by then, that
    start says so and does not start another one.
  - A serve that holds the profile but has not written its runtime file still starts, or macOS asks
    it for the Keychain password. A start then does not ask for the single-instance lock
    (`waitingServePid`): the request would hang, and Chromium kills an unresponsive holder after 20
    seconds, with the open prompt. The shell waits instead. After 30 s the app says "the server is
    still starting", and a shell then waits for as long as that serve lives. When it ends, the shell
    opens the app as if it was just clicked. A second `orca serve` of the profile also leaves such a
    serve alone: it exits with code 3, so its supervisor tries again.
  - So the app has no server of its own and no second port: the desktop port ladder (6768 to 6799)
    is only the default app's.
  - A Node `orcad` serve holds the profile lock, and the app refuses it ("Orca could not start",
    `main-process-preflight-failure.ts:10-19`).
  - **Network** (owner, 2026-12-02). A profile's serve without `--bind` listens as the desktop app
    does: on loopback until a device pairs, then on the network, never for public addresses unless
    `--allow-public` (`serveNetworkOf`, `app-profile-serve-network.ts`). With `--bind`, upstream's
    serve rule: on the network from the start.
  - **Serve settings** (item 137, 2026-12-10). `orca profiles set-serve <id|default> [--bind <ip>]
    [--pairing-address <host>] [--refuse-public | --no-refuse-public] [--pairing on|off]` saves the
    serve job's flags next to the port: `serve` in the profile's entry, `defaultServe` for the
    default app (`savedServeFlags`, `app-profile-paths.ts`). Each call replaces all of them; no
    option removes them. Every job that Orca writes carries them (`orca serve service install`,
    so Start at login and a terminal serve's job; its own flags come first), and so does the
    supervised serve that an app start starts without a job (`startProfileServe`). `set-serve`
    also rewrites the arguments of an existing job and restarts a loaded one, as `set-port` does.
    Nothing saved: the job stays `serve --supervise --no-pairing` on the default bind. Saved
    settings pass `--refuse-public` unless `--no-refuse-public`, so a network bind or pairing
    address never accepts public addresses by itself. The values are checked as `orca serve`
    checks its flags (`resolveServeBindValue`, `getServeOptionValidationError`). `--pairing on`
    drops `--no-pairing`: the job then makes a pairing offer at each start, and its log holds it.
  - **Quit and Quit Completely** (owner, 2026-12-03; replaces phase 2's "Keep running in the
    background" setting, which is gone). macOS's Quit (the app menu's Cmd-Q and the Dock's Quit)
    closes the windows only; the profile's serve always keeps running (upstream #15537), also with
    no window open, where Quit then does nothing visible (owner: fine). Closing the last window
    never stops the serve either. Upstream's "Quit Completely..." (the app menu, the tray and the
    Dock tile's menu; owner, 2026-12-05: one item for both) asks first, then stops every terminal
    session as upstream's does, and then stops the serve instead of quitting: a supervised serve
    stops through its `serve --supervise` parent, which otherwise starts an exited serve again
    (`quitAndStopAllSessionsFromUserCommand`, `quitServeCompletely`, `serveStopTarget`). The
    Profile Manager row's "Quit Completely" (another process) stops only the serve; the terminal
    sessions stay in the terminal daemon.
- **Dock tile and Login Items** (owner, phase 3, 2026-12-03).
  - A profile's serve keeps its Dock tile and running dot with no window open: it starts as an
    accessory app (upstream) and its runtime start switches it to the regular policy without
    `dock.show()`, which would take the foreground (`installProfileDockMenu`, `app-profile-dock.ts`).
    A click on the tile opens a window in the serve (upstream's activate handler). The tile's menu
    has Open Window and Quit Completely.... Other serves still hide the tile without a window
    (#16061).
  - So the Dock tile no longer tells the Profile Manager whether a profile shows a window: the serve
    writes its pid to `profile-window-open` in userData while its main window is open
    (`recordProfileWindow`); the list counts it only for the runtime's own pid.
  - Login Items: the profile's serve LaunchAgent names the profile app in
    `AssociatedBundleIdentifiers`, so System Settings > General > Login Items > Allow in the
    Background should list it under the profile app's name and icon. A job written by an earlier
    build gets the key at the serve's next start; launchd reads it at the next login. Not verified
    on screen: macOS may honour the key only when the app and the job's program share a signing
    team (profile apps are ad-hoc signed; the job runs the default app's `orca`), and the list is
    readable only with an admin password (`sfltool dumpbtm`).
  - End to end (2026-12-05, a throwaway profile under a temp HOME; a copy of the installed
    1.4.287-dlux.1 app with this stack's `out/` in its `app.asar`). Opening the profile with no
    serve started a supervised serve whose window opened in it, with the marker holding the serve's
    pid (state Open). Closing the window removed the marker and kept the Dock tile and running dot
    (state Background); reopening the app gave a window in the same serve. Quit (the quit Apple
    Event that the Dock's Quit sends) closed the window and kept the serve; a second Quit with no
    window did nothing. The tile's menu showed Open Window and Quit Completely above macOS's items;
    Open Window opened a window; Quit Completely stopped the serve and its supervisor (state Off).
    A terminal `orca --profile <id> serve` wrote the LaunchAgent, not loaded, with RunAtLoad and the
    profile app's bundle id in `AssociatedBundleIdentifiers`, and turned on only "Restart service at
    login". It needs an `orca` command on PATH for that, else it says so and serves anyway. Not
    driven: the Login Items list itself and "Open app at login".
- **Two settings** (owner, 2026-12-02 and 2026-12-03; both off by default), each in the app's own
  Settings > General and, but for "Open app at login", in the Profile Manager row's "…" menu and
  Edit dialog. ("Keep running in the background" is gone: Quit never stops the serve.)
  - **Restart service at login**: the profile's serve LaunchAgent (RunAtLoad). On writes it, off
    removes it (`serve service install --no-start`, `serve service uninstall --keep-running`);
    nothing starts or stops.
  - **Open app at login**: the app's own macOS login item, as the Dock's Options > Open at Login.
    macOS lets an app set only its own, so only the app's Settings sets it, the default app's too.
    The app keeps a copy (`open-at-login` in its userData) at its start and in Settings; the Profile
    Manager shows that copy, disabled ("in its Settings").
  - A profile's `orca serve` from a terminal (not `--supervise`, so not a launch job) turns on
    "Restart service at login": it writes the LaunchAgent with the same flags, without starting it
    (`rememberTerminalProfileServe`). The default app's serve changes nothing.
  - No one-off job without a login item, and no copy of the unit in userData (owner, 2026-11-28).
    `rename` and `set-port` update the LaunchAgent (`serveJobFileOf`). A loaded job without its
    file is not stopped: it keeps running on the old path or port.
- **Quit Completely and Start in background** (the row's "…" menu, the default app's row too).
  Quit Completely... starts the app again with `--orca-quit-completely` (`open -n -a`); its serve
  gets the request (second-instance) and runs its own Quit Completely...: it asks, stops every
  terminal session in its window, then stops itself through its supervisor, so a login job does
  not restart it; the settings stay, so the next login starts it again (owner, 2026-12-05: one
  Quit Completely for both). The Kill all of the sessions runs in that serve's renderer, so it is
  that serve's request rather than a signal from the Profile Manager. Start in background starts
  the serve without a window, as an app start does (`startProfileServe`).
- **The default app runs as its serve too** (owner, item 82, 2026-12-05: "the same as the
  profile apps"). On macOS, a packaged default app start (not a background, test or
  `--user-data-dir` start) opens its window in the serve that holds the default userData, as a
  profile app does (`endsDefaultAppStart`, `app-profile-startup.ts`; `openProfileInServe` with id
  `default`). No serve runs: it starts its "Restart service at login" job
  (`com.stablyai.orca.serve`), else a supervised `orca serve --supervise --no-pairing` on the
  default app's saved port, marked `ORCA_APP_STARTED_SERVE=1`. A serve that holds the default
  userData but that the app did not start (another launch agent, such as a bots server with
  `--bind 0.0.0.0`, or a terminal) still gets the window, as upstream does, and keeps upstream's
  behaviour otherwise.
  - **The app's own serve** is the one an app start started, or its own login job (launchd names
    the job in `XPC_SERVICE_NAME`; `isDefaultAppOwnServe`). It writes its pid to `app-serve` in
    userData, and behaves as a profile's serve: Dock tile kept without a window, Open Window and
    Quit Completely... on the tile, the window marker for the Profile Manager, Quit closes only
    the windows. Only the serve that an app start started listens as the desktop app (loopback
    until a device pairs); the login job and terminal serves keep upstream's network rule.
  - **Not the app's own serve:** no kept Dock tile, no Quit Completely..., and the Profile
    Manager's Quit Completely refuses it ("Stop it where it was started"). Nothing in the app can
    stop such a server.
  - **No serve comes up** within 30 s: unlike a profile, the default app then runs as today's
    desktop app, rather than not at all.
  - **Menu bar icon:** an app's own serve (a profile's or the default app's) shows the desktop
    app's menu bar icon; upstream showed it only without serve. Its Quit closes the windows.
  - **Cold start links and files:** macOS hands an `orca:` link or an Open With file to a start
    only after will-finish-launching, so a start that hands over waits for ready and passes them
    on as arguments (the open script, or `open -n` to the running serve), with its own arguments.
    A start that lost the single-instance lock to a running serve never gets ready (Electron), so
    it waits 1 s instead, then exits (end to end, 2026-12-08: it stayed running without a window).
  - **Chat agents across a restart:** upstream runs chat agents under the terminal daemon only in
    the desktop app (#47783), not in serve. In the serve model, closing the windows or Quit does
    not restart anything, so running chat agents keep running. Quit Completely..., an update or
    a crash restarts the serve, and the chat agents running in it end, as in a profile.
  - **Updates:** the default app's serve installs updates through upstream's supervised serve
    path (`supervised-headless-serve`): the supervisor restarts the serve from the new bundle.
    That path opens no window, so the new serve opens it itself (section 7). Profiles have the
    updater off.
  - **Migration:** nothing writes a login job or a login item. A user's "Open at Login" opens the
    app, which starts its serve; a user's existing default serve job is used as is.
- **States** in the words of the design: "Open" (a window is open, in the profile's serve or, for
  the default app, in the app), "Background" (a server runs without a window), "Off". The row's
  button says "Show" for an open profile, else "Open".

- **Open.** Each row has "Open", the default profile's row too: `open -b <bundleId>`. It brings the
  profile to the front with a window, or starts it.
- **Messages.** Use the profile's unix socket and token from `orca-runtime.json`, as the CLI does
  (`src/cli/runtime/metadata.ts:11-31`). No new port.
- **Profiles menu** (owner): a top-level "Profiles" menu in the menu bar of every profile, of the
  default app and of the Profile Manager. It lists each profile with its state, a check mark on the
  current one, and "Profile Manager…". A click on a profile does the same as "Open". It is built in
  `src/main/menu/register-app-menu.ts` (fork) as its own top-level menu.

### The Profile Manager app

Owner decision: the Profile Manager is an app inside the default app's bundle, as Xcode keeps
Simulator and Instruments inside its own bundle. It is not part of Settings.

- **Where:** `<default app>/Contents/Applications/Orca Profile Manager.app`. Finder does not show
  it, except with "Show Package Contents". The user opens it with "Profiles > Profile Manager…" in
  any Orca app, or with `orca profiles manager`.
- **Build:** the release builds it and signs it with the release identity, as its own step before
  the outer bundle is sealed. `Contents/Applications` is sealed as data, not as nested code, so the
  outer signature does not sign the nested app by itself. Orca does not sign it on the Mac. It
  updates with the default app.
- **Shape:** its own `Info.plist` (bundle id `<default appId>.profile-manager`,
  `OrcaAppRole = profile-manager`, `CFBundleURLTypes` for `orca:`), its own icon, its own copy of the
  main executable and of the four Electron helper apps (the helper rule of section 1), and a copy of
  `Electron Framework.framework` (a linked framework stops every child process, section 12, U4).
  Its `CFBundleName` and display name are "<outer CFBundleName> Profile Manager" ("Orca @dLux
  Profile Manager" in the fork): macOS shows `CFBundleName` in bold in the menu bar. Electron finds
  its helpers as `Frameworks/<CFBundleName> Helper*.app`, so the helper copies carry that name, in
  the folder, the executable and the `Info.plist`; the release identity signs them in afterPack.
  The About, Hide and Quit items of its app menu use that display name too
  (`profileManagerAppMenu`). `app.setName` keeps "Orca Profile Manager": it selects the Keychain
  item, so a change would make a new item and a prompt.
  The other `Frameworks/*.framework` entries and all `Resources/*` entries are relative links to the
  outer bundle. The framework copy costs 289 MB on disk and about 119 MB in the zip and the dmg
  (about +40 %). Idea, not tried: link the framework and start the nested helpers with
  `--browser-subprocess-path`.
  Measured: checked alone, the nested app fails `codesign --verify --strict` (its links point out of
  the nested bundle), and the outer app passes `codesign --verify --deep --strict` (the links stay
  inside the outer bundle). Slice 3 also checks Gatekeeper on a quarantined download of the whole
  app, so that Gatekeeper assesses the nested app too.
- **Alternative location:** `Contents/Helpers/Orca Profile Manager.app`, if Gatekeeper or Launch
  Services treat `Contents/Applications` badly.
- **Mode:** it starts Orca in Profile Manager mode: the main process opens only the Profile Manager
  window. It starts no runtime, no agents and no updater. Its userData is
  `~/Library/Application Support/Orca Profiles/.manager/`. It is independent of the profiles, and
  works when no profile runs.
- **`orca:` handler:** Launch Services does not always register an app inside another app's bundle
  by itself. So the default app, at each start, runs `lsregister -f` on the nested app and sets the
  nested bundle id as the `orca:` handler (`LSSetDefaultHandlerForURLScheme`). Until that is done,
  the default app can still get an `orca:` link: it then passes the link to the Profile Manager
  (`open -a <nested app> <url>`) and does not open its own main window. Slice 3 checks that Launch
  Services opens `orca:` links in the nested app (unknown U8).

## 5. The `orca:` URL

- **Today.** The build registers the scheme: `config/electron-builder.config.cjs:256` (fork) writes
  `CFBundleURLTypes`. The `open-url` handler (`src/main/index.ts:150-156`) claims only the links
  that `isRoutedOrcaDeepLink` accepts: skill-share links and plugin-install links
  (`src/main/startup/open-routing/orca-deep-link-url.ts:5-7`). A cold start reads the same two
  kinds from `argv` (`index.ts:172-173`). Pairing links (`orca://pair?code=…`,
  `src/shared/remote-runtime/pairing/pairing.ts:19,41`) never go through `open-url`; the user pastes
  them. The app calls `setAsDefaultProtocolClient` only on Windows
  (`src/main/startup/open-routing/orca-protocol-registration.ts:12`).
- **Launch Services.** When several bundles claim a scheme, the stored default
  (`LSSetDefaultHandlerForURLScheme`) wins. Without one, Launch Services selects one by its own
  rules, which are not documented and not stable. The fork and official Orca both claim `orca:`
  today (fork `PATCHES.md`, "Not changed on purpose").
- **Design.** The Profile Manager app is the handler. The default app sets it as the handler at
  each start (section 4), on macOS too (extend `orca-protocol-registration.ts:12`, which today
  registers only on Windows).
  Profile apps do not claim the scheme (section 1). The default app keeps its claim, because its
  bundle comes from the release.
- **Dispatch.** The Profile Manager takes **every** `orca:` URL:
  - mode `profile` with profile X (or the default profile): forward the URL to X, with no window;
  - mode `ask`: show only the chooser window, with the profiles (running ones first) and an
    "Always use this profile" box that sets the mode. It never opens the default app's main window.
  - If the Profile Manager started only for this link, it quits after the forward.
- **Forward.** `open -a <appPath> <url>` sends the URL event to the running app, or starts the app
  and then sends it. The `open-url` handler is registered before `ready` (`index.ts:150`), so a cold
  start gets it. Slice 1 verifies that Electron fires `open-url` for a scheme that the bundle does
  not claim (unknown U2). Fallback: a new runtime call over the target's socket that passes the
  URL to the same handler; for a stopped target, start it with `open -b` first, wait for
  `orca-runtime.json`, then make the call.
- **Target.** The target still filters with `isRoutedOrcaDeepLink`, so a forwarded
  `orca://pair?code=…` is dropped. Design: the target accepts every `orca:` URL in `open-url`. It
  routes skill-share and plugin-install links as today, and opens the "add remote host" dialog with
  the code filled in for a pairing link. Other `orca:` URLs show "This link is not supported".

## 6. CLI

**Today.** `orca` uses `ORCA_USER_DATA_PATH`, else the platform default
`~/Library/Application Support/orca` (`src/cli/runtime/metadata.ts:42-58`,
`src/cli/runtime/launch-user-data-path.ts:11-21`). Then it reads `orca-runtime.json`. A packaged
macOS terminal inherits `ORCA_USER_DATA_PATH` from the main process (`configure-process.ts:254`) and
gets the app's `bin` folder first in `PATH`; it does not get `ORCA_CLI_COMMAND`
(`src/main/ipc/pty/host-env/assembly.ts:295-301`). So `orca` in a profile terminal talks to that
profile with no new code.

**Flag clash.** `--profile` is already the browser profile flag
(`src/cli/specs/browser-basic.ts:232-275`, `src/cli/specs/browser-advanced.ts:10`,
`src/cli/browser/browser-tab.ts:80`). `orca profile state … --profile-id` is upstream's in-app
profile (`src/cli/specs/profile-state.ts:6-19`).

**Design** (owner confirmed).

- `orca --profile <id> <command> …` (also `--profile=<id>`): valid only before the command. The
  CLI entry removes it from `argv` at the start of `main()` (`src/cli/index.ts:45-48`), before the
  version check and before `parseArgs` (`index.ts:74`) and `validateCommandAndFlags`
  (`src/cli/arguments/args.ts:216`, called at `index.ts:104`). Those two would reject the flag, and
  a global value flag would also take the browser `--profile`. The entry finds the id in the
  registry and sets `ORCA_USER_DATA_PATH`. Then every command works with no change of its own.
  After the command, `--profile` keeps its browser meaning.
- `ORCA_PROFILE=<id>` does the same.
- Order: `--profile`, then `ORCA_PROFILE`, then `ORCA_USER_DATA_PATH` (set in every Orca terminal),
  then the default profile.
- An unknown id stops with an error that lists the ids.
- `orca profiles create|rebuild|remove|list|manager` are local commands. They do not need a
  running app or runtime (Node, `cp`, `ln`, `plutil`, `codesign`, `lsregister`).

| Command                                                                                   | Profile scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Runtime commands (`chat`, `terminal`, `worktree`, `tab`, `agent`, `project`, `status`, …) | one profile, from the order above                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `orca open`                                                                               | starts that profile app with `open -a <appPath>`, not `open -n … --user-data-dir` (change `launch.ts:85-91,110-116`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `orca serve`                                                                              | **one server per profile** (owner), on the profile's own port from the registry (section 4). On the `orcad` runtime (`resolveLocalServeRuntime`, `src/cli/runtime/launch.ts:171-195`), serve runs the Node server from the default app's resources, and keeps the default app's TCC identity. It finds the profile only through the marker file, and then applies the profile's `ORCA_HOME_DIR`. It does not use the Electron Safe Storage item: `orcad` has its own host keys (`src/main/credentials/saved-credential-readability.ts:5`). `orca --profile work serve` serves "work"; without `--profile`, the default profile. Each profile has its own port and pairing identity, because both are per userData (`runtime-rpc-lifecycle.ts:135-146`). A profile's serve starts `<profile appPath>/Contents/MacOS/<executable>` (the `appPath` from the registry), not the default app's executable that `launch.ts:204-231` starts today. On the Electron runtime, serve then has the profile's Keychain item, `~/.orca` folder and TCC identity. The main process also finds the profile from the marker file in userData (section 1). The existing rule stays: serve refuses a profile that an Orca process already runs (`src/cli/runtime/serve-electron-preflight.ts:67`, the per-userData lock at `desktop-profile-instance-lock.ts:22`). |
| `orca serve service install/status/uninstall`                                             | one LaunchAgent per profile. The label and log already carry a hash of the userData (`serve-service-unit.ts:52-54,68-71`). The unit's command runs the profile's executable, as above.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `orca profiles list [--json]` (plural, so it does not clash with `orca profile state`)    | all profiles: id, name, app path, service status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| CLI registration (Settings > Command line)                                                | only in the default app; hidden in profiles                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

## 7. Updates

- The updater is off in a profile app and in the Profile Manager. A profile runs the code of the
  default app through its links, so it follows the default app's version with no update of its own.
- **Built (2026-12-14, `dlux/profile-updates`; dlux, 2026-12-12: only the default app updates).**
  - A profile app's serve checks for a newer stable release (`fetchLatestStableReleaseTag`) a
    minute after it starts and then daily. It never downloads. A newer release opens the default
    app with `--orca-update-check` (`open -n`, so a running default app gets it as a second start),
    once per version; the default app then runs its menu check and offers the update as usual.
  - With a profile in `profiles.json`, the default app hands an update to Squirrel only at install
    (the deferred staging of team-managed updates), so a plain quit of the default app installs
    nothing under a running profile app.
  - Before it installs, the default app lists the profile apps that are not stopped (the Profile
    Manager's states, "running" and "background") and asks once: "Close Them and Update" or
    "Later". Close runs each one's Quit Completely (the Profile Manager row's `stop`): each asks,
    stops its terminals and agents, and stops its serve. The default app waits up to a minute until
    all are stopped and their processes have ended, then installs. One that stays open stops the
    install, and the update card names it.
  - **After the update, the new version opens what the old one closed** (`app-profile-reopen.ts`).
    ShipIt starts nothing for a supervised serve, and the supervisor starts only the serve.
    - The default app's own serve opens its window when it finds the handoff file of this update
      (`isServeStartAfterUpdate`): phase `install-requested`, its own version as the target, at most
      10 minutes old. The old version writes that file and the supervisor removes it once the serve
      is ready, so a restart, a crash or a later login opens nothing. Linux and a serve that the app
      did not start never look for it.
    - Before the install, the old version notes in `reopen-after-update.json` whether it shows a
      window and which profile apps it closed. The new version opens exactly those, one without a
      window without one. A profile app updates itself at that start.
    - The note works once: every start of that serve removes it. When the install fails or is
      cancelled while the app runs on, the closed profile apps open again at once.
    - Versions up to 1.4.323-dlux.4 write no note. After an update from one, the main window opens
      and the profile apps need one click.
  - A profile's serve that started before the update (for example when the default app was replaced
    by hand) runs the older Orca until it starts again. When its window gets the focus and the
    installed Orca is newer, the app asks "Restart to finish the Orca update?" with "Restart Now"
    and "Later"; after "Later" it asks again a day later (`offerRestartAfterUpdate`). Restart Now
    quits the serve; its supervisor starts it again and updates the profile app first (Refresh,
    below), and the window opens again. A serve without a supervisor does not ask. The check for a
    newer release compares with the installed Orca, not with the running one.
  - The default app's own serve asks the same. Upstream's prompt "Orca was updated on this computer
    while it was running" does not show in these serves (`startInstalledBundleReplacedWatch`).
  - Every restart of such a serve goes the same way (`relaunchApp`, `app-profile-serve-restart.ts`).
    `app.relaunch` started a second serve, with no window and no supervisor, that held the profile.
- **Restart rule** (the first plan; the built rule above quits and does not restart) (owner: acceptable; "The Chrome apps quit in that case, too"). A running profile
  must not see the default app's files change under it: a new framework or a new `app.asar` with an
  old main process can crash it. So:
  - When an update is ready, the default app does not install it while a profile runs. Its update
    card shows "Restart all Orca apps to update".
  - That action quits each running profile (a runtime call over its socket) and stops each
    profile's serve service (`launchctl bootout`). Then it installs the update, starts the default
    app, starts again the services that ran, and then the profiles that ran. A profile whose
    service runs opens its window in that service (section 4).
  - `autoInstallOnAppQuit` (`src/main/updater/lifecycle/updater-setup.ts:156` (fork)) stays off while
    a profile runs, so a quit of the default app alone does not install it.
- **When the thin bundle must change.** When the template key changes: `templateKeyOf` in
  `app-profile-bundle.ts`, a hash of the parts of the default app that a profile copies or links:
  - the code of each executable in `MacOS`, of the profile's notification helper, of the Electron
    framework and of each Electron helper app: the hashes of the code pages in the signature. Not
    the cdhash: it also covers the `Info.plist` and the signing times of nested code, so it is
    different in each release of the same code;
  - the `Info.plist` and the entitlements of the app and of each helper app, without the keys that
    name the release (`CFBundleShortVersionString`, `CFBundleVersion`, `ElectronAsarIntegrity`);
  - the names in `Frameworks` and `Resources`.

  So an Orca release with the same Electron and the same small executables needs no rebuild. The
  profile app's own `Info.plist` then keeps an older version number, which only Finder shows: the
  loader sets the version from the default app's `app.asar`, and `app.getVersion()` gives it to the
  update check, the About panel and the diagnostics. An Electron upgrade needs a rebuild.

- **Refresh (built, 2026-11-25).** A profile app copies the runtime at create, so after an Orca
  update it can run an old Electron runtime with the new `app.asar`. Its `Info.plist` records the
  template key of its copies (`OrcaProfileTemplateKey`). At start, before the server check, the
  profile app compares the key of the default app with its own (`refreshOutdatedProfileApp`,
  `app-profile-refresh.ts`).
  `<userData>/profile-runtime-check.txt` keeps the default app version and the key of the last
  check. A start with the same version and key, whose `MacOS/<executable>` and
  `Frameworks/<CFBundleName> Helper (Renderer).app` exist, reads no executables. The file changes
  only after a check or a refresh that worked.
  - Same key: no work and no new signature.
  - Another key: the app builds a fresh bundle next to it from the default app, with the steps of
    create (`buildProfileBundle`: the copied runtime, the helpers in the profile's name, links for
    every `Resources` entry, the profile keys and the template key, an ad hoc signature). Nothing
    comes from the old bundle, so no Finder data of it (Finder information, the `Icon` file) can
    block the signature. Then the live bundle moves to `<Name>.app.pre-refresh` and the new one
    takes its place; a failed second rename moves the live bundle back. The data stays. The
    new build then takes over the Keychain key (below), and the start goes on as any start: the
    profile's serve job restarts from the new bundle, and the window opens in it (section 4).
  - The profile's icon: the refresh writes the kept icon (`profile-icon.icns` in userData) into
    the new bundle before the seal, as create does, and sets the Finder custom icon after the
    signature, as `set-icon` does (`app-profile-bundle-icon.ts`). The Finder icon is best
    effort: a failure is logged and the refresh goes on. Accepted (owner, 2026-11-25): a Finder
    icon set by hand (Get Info) without a kept icon goes back to the generated icon after a
    refresh.
  - Leftovers (`settlePreRefresh`): the profile id in the `Info.plist` of each
    `*.app.pre-refresh` finds the profile's previous bundles, not their path, so a Finder rename
    of the app does not bring an old bundle back. The started profile app removes them. When no
    live bundle of the profile exists (a refresh stopped between its two renames), the Profile
    Manager list moves the newest one back in place; it waits while a `.<id>.refresh-*` folder
    shows a refresh that runs now. A link is removed, never brought back, and its target stays. A
    leftover whose `Info.plist` cannot be read as XML is no profile's. Rename and remove delete the
    profile's leftovers; this is cleanup only, so a failure there does not stop them.
  - A failure leaves the bundle as it was: the app shows the error and starts with the old runtime.
  - **A server-only profile (2026-12-26).** `orca --profile <id> serve`, or its LaunchAgent, runs
    the same refresh before it starts the Electron server from the bundle
    (`app-profile-serve-refresh.ts`, called in `serveWithElectron`). Nobody may be at the screen to
    answer macOS, so when the new build does not get the Keychain key (`refused` or `unanswered`
    below), the previous build goes back in place and the next start tries again. A failed refresh
    writes one line to the serve log, and the server starts from the old bundle. The Electron server
    itself changes no bundle, as it runs from it: it only logs a refresh that is still due
    (`noteOutdatedServingProfileApp`). A server that runs during an update keeps its bundle until it
    starts again. The `orcad` runtime of serve does not run the profile's bundle and checks nothing.
  - One refresh of a profile runs at a time: it holds `<userData>/profile-keychain.lock`
    (`O_EXLOCK`, which the kernel drops when the process ends). A second start with a refresh to do
    waits, then finds nothing to do; after 15 seconds it goes on with the bundle that is there. The
    Electron server waits up to 60 seconds, then exits, and its supervisor tries again.
- **The Keychain handoff (built, 2026-12-26; `native/macos-keychain-handoff`,
  `app-profile-keychain-handoff.ts`).** An ad hoc signed app has no team: macOS knows it only by
  the hash of that one build. The Keychain item of the profile (`orca-<id> Safe Storage`) trusts the
  build that made it, so each rebuild was a new program for macOS, which asked for the login
  password. Only the build that makes an item gets it without a prompt, so the new build makes the
  item again, with the same key:
  1. The refresh writes `<userData>/profile-keychain-handoff`, swaps the bundles, and starts the
     new build as Node (`ELECTRON_RUN_AS_NODE`) with the addon's `take`. That starts the previous
     build (`<Name>.app.pre-refresh`), which can read the key, with `give`.
  2. `give` writes the key into the pipe that it inherited. The key is only in the native memory of
     the two processes and in that pipe: not in JavaScript, arguments, the environment, a log or a
     file. `give` works only in a `.pre-refresh` bundle, for a profile app in the same folder, into
     a pipe, and only for the item of its own profile. The addon runs in the profile app like any
     code of the same user.
  3. `take` adds the temporary item `orca-<id> Safe Storage (update)`, reads it back and compares
     the key, deletes the real item, adds it again, reads it back and compares, and deletes the
     temporary item. So a copy of the key that a build can read exists after every step.
  4. The file of step 1 goes. While it is there, the next start finishes the handoff first, and the
     previous bundle stays.

  Keychain UI is off in both processes, so the handoff itself never shows a prompt. Results:
  - `done`, and `none` (the profile has no item).
  - `refused`: no build reads the key without a prompt, for example with the previous bundle gone.
    The Keychain does not change, the file of step 1 goes, and macOS asks once, as before.
  - `unanswered`: the previous build did not answer in 15 seconds. The file and the previous bundle
    stay, and the next start tries again.
  - `later`: the keychain is locked, or `take` crashed twice. As `unanswered`, but nobody knows whose
    the real item is, so the previous build never goes back in place.
  - `blocked`: only the temporary item is there and it cannot become the real one now. The profile
    does not start, as Electron would make a new key that opens none of the saved logins. The app
    says so; a server exits with code 3, so its supervisor waits and tries again without counting a
    crash.

  The Electron server holds the lock shared from before ready until it has read its key
  (`holdProfileKeychain`), so it never looks for the item while a handoff makes it again. It and
  the ready handler share one check that the keychain answers (`withholdUnreachableKeychainForServe`):
  the first read blocks the process while macOS asks, and a second check would time out behind a
  late "Always Allow" and leave the run without its secrets. A server
  process that is older than the swap stops, and its supervisor starts it again from the new build.
  `native/macos-keychain-handoff/prove-handoff.ts` proves this with real Electron and signatures in
  a scratch `HOME`: a stop after each step, starts at the same time, a locked keychain, a
  previous build that does not answer, and a server that runs on across an update.

- **Menu-bar name** (owner, 2026-11-25). macOS shows `CFBundleName` in bold in the menu bar, and
  Electron finds its helpers as `Frameworks/<CFBundleName> Helper*.app`. So create and refresh
  (`copyAppRuntime`) set `CFBundleName` to the profile name, and copy each helper app as
  `<profile name> Helper (…).app`, with its executable and `Info.plist` renamed, signed again ad hoc
  with its own entitlements. A profile name has at most 200 bytes, so that
  `<name> Helper (Renderer).app` fits in a file name.
  - A rename in the Profile Manager or in Finder does not sign again: the Dock
    and the window show the new name at once. The bold menu-bar name follows at the next refresh:
    a refresh also runs when `CFBundleName` differs from the app's file name.
  - Accepted (owner, 2026-11-25): the helpers lose the default app's signature, so macOS can ask
    once again for privacy permissions (for example the microphone) in each profile.
- If the default app moves or is renamed, the links break. There is no "Repair" in v1 (owner): the
  user makes the profile again with the same name. A new profile with the id of an existing data
  folder uses that folder again (section 9).
- Option a (fallback) needs a full rebuild after each update, with lost grants each time.

## 8. Icons

**Owner decision (2026-11-20):** reimplement the renderer of dock-icon-badger (MIT) in
TypeScript inside Orca. No Python at run time, and no Python in the repository. Port `ref-match`
first, then the other styles.

### Image library

Orca has no general image library. `sharp`, `canvas` and `jimp` are not dependencies.
`pngjs` is a dev dependency only, and `fflate` (zlib) is a runtime dependency (`package.json`, `upstream-stable`).
So:

| Layer                                                               | Tool                                                                                                                | Why                                                                                                                                    |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Raster core: masks, blur, resize, polygons, compositing, the styles | **plain TypeScript** on `Uint8Array` RGBA or alpha buffers (1024 x 1024), with `Float64Array` for the curl geometry | Deterministic, so golden tests can compare it with the Python output. It runs in Node (vitest) and in the renderer. No new dependency. |
| Character badge (text to image)                                     | **AppKit through `osascript -l JavaScript`** (`NSString` drawing, heavy system font, 1024 px sRGB bitmap)           | Text needs a font rasterizer. AppKit has one, with emoji, and the CLI has no Chromium.                                                 |
| Decode an uploaded badge (PNG, JPEG, WebP, SVG)                     | `NSImage` in the same AppKit script                                                                                 | AppKit decodes all four. SVG needs no cairo.                                                                                           |
| Decode an uploaded ICNS icon                                        | used as it is; the default app's `.icns` is read by its largest PNG entry, else by `NSImage`                        | No conversion needed.                                                                                                                  |
| Encode PNG                                                          | a small writer on `node:zlib` (`src/cli/app-profiles/app-profile-icns.ts`)                                          | Runs in the CLI.                                                                                                                       |
| Live preview                                                        | `orca profiles icon-preview` in a child process of main (`makeAppProfileIcon`, then the largest PNG of its `.icns`) | One code path for the CLI, the preview and the output. No window stops while the icon is made.                                         |

Do not use Canvas 2D drawing (`filter: blur()`, `drawImage` scaling, path fill) inside the core.
Their anti-aliasing and blur differ from Pillow, and they can differ between GPU and CPU. The core
copies Pillow's algorithms, so the output matches.

### `.icns`

Make the 10 iconset sizes (16 to 1024, with `@2x`) with the core's Lanczos resize. Write the file
with a TypeScript writer: the `icns` header and one PNG entry for each size, as in the fallback
writer of `write_icns` in `dock_icon_badger.py` (about 25 lines). It needs no tool and no
temporary folder. `iconutil -c icns` (part of macOS) is the fallback if macOS refuses the file.
`orca profiles create` writes the first icon into the bundle and signs once. A later icon change
does not sign again: a new ad hoc signature changes the app's code identity, and the Keychain then
asks the user again for the app's stored keys (owner decision, 2026-11-23). The change sets a
Finder custom icon (NSWorkspace `setIcon:forFile:options:`, as Get Info does): it writes the
bundle's `Icon\r` file and the FinderInfo flag, not the signed contents. The profile's userData
keeps the icon (`profile-icon.icns`); the profile app sets its Dock tile from that copy at start.

### What the port needs

Counts are code lines of `dock_icon_badger.py` (854 lines in total; comments and empty lines not
counted).

| Part                                    | Python functions                                                                                                                                                                               | Lines     | Phase     |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | --------- |
| Constants of the icon grid and the curl | lines 24-68                                                                                                                                                                                    | 31        | ref-match |
| Squircle path parser and mask           | `_svg_path_polys`, `_arc`, `squircle_mask`, `SQUIRCLE_D`                                                                                                                                       | 66        | ref-match |
| Helpers                                 | `shadow`, `edge_ring`, `ss_`, `bez`                                                                                                                                                            | 15        | ref-match |
| Base icon normalization                 | `masks`, `apple_icon`, `normalize_icon` (only the "macOS-shaped" path for the Orca icon)                                                                                                       | about 45  | ref-match |
| Badge image                             | `Logo` (`sized`, `on_white`), `fill_holes`, `key_out_white`                                                                                                                                    | about 45  | ref-match |
| Curl                                    | `grid`, `_paper`, `page_curl`, `st_ref_match`                                                                                                                                                  | 70        | ref-match |
| Parameters and `.icns`                  | `style_params`, `write_icns`                                                                                                                                                                   | about 35  | ref-match |
| Other styles                            | tiles, `frosted`, `liquid-glass`, `round`, `sticker`, `stamp` (87); `page-curl` (34); `gentle-curve`, `rolled-cylinder`, `round-peel` (20); `dominant_color`, `tint` (14); shared helpers (17) | 172       | ported    |
| Not ported                              | CLI, preview sheet, SVG rendering through cairo, `.app` and `.iconset` loading, the web UI server                                                                                              | about 110 | —         |

So `ref-match` needs about 300 lines of Python. Pillow and numpy give some parts that TypeScript
must now supply:

| Primitive                                            | Pillow behavior to copy                                                     | Used by                                |
| ---------------------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------- |
| Gaussian blur                                        | `ImageFilter.GaussianBlur` (Pillow's extended box blur, 3 passes)           | shadows, `key_out_white`, frosted      |
| Lanczos resize                                       | `Image.LANCZOS` (16 calls)                                                  | badge sizes, iconset sizes             |
| Polygon fill with supersampling, then box downsample | `ImageDraw.polygon` at 4x or 8x, then `Image.BOX`                           | squircle, flap                         |
| Min and max filter                                   | `MinFilter`, `MaxFilter`                                                    | `edge_ring`, body margin, `fill_holes` |
| Flood fill                                           | `ImageDraw.floodfill`                                                       | `fill_holes`, `key_out_white`          |
| Alpha compositing                                    | `alpha_composite`, `putalpha`, `ImageChops.multiply`, `lighter`, `subtract` | everywhere                             |
| Rotation                                             | `Image.rotate` (bicubic)                                                    | `sticker`, `stamp` only                |

Estimate: about 700 lines of TypeScript for `ref-match` with the primitives, and about 1,200 for
all 14 styles. Put the core in `src/shared/icon-badger/` (no Electron import), the PNG and `.icns`
I/O and the AppKit text badge in `src/cli/app-profiles/` (the CLI build keeps them; electron-vite
replaces `out/main`). Keep the MIT
notice of dock-icon-badger in the ported files.

### Ported styles

The port has 14 styles (`ICON_STYLES` in `src/shared/icon-badger/badger.ts`): `ref-match` (the
default), `ref-match-bigger`, `white-tile`, `tint-tile`, `frosted`, `round`, `sticker`, `stamp`,
`liquid-glass`, `page-curl`, `page-curl-small`, `gentle-curve`, `rolled-cylinder` and `round-peel`.
Each one has a golden test against the tool's `web/thumbs/<style>.png`.

**`sticker` has its own limit.** The reference used the SVG badge at 4096 px; the test uses the PNG
badge. The edge of the PNG badge is a little fainter at its top and bottom, so the traced backing is
1 px shorter at each end. The box search then picks a different box, and the badge sits 1 px lower.
A raster of the SVG badge's outline at 4096 px gives the reference's box and bounding box. So the
port is correct, and the difference comes from the badge source. A second test checks the die-cut
with the reference's box and bounding box at the normal limit.

### Tests against dock-icon-badger's own output

- **Fixtures:** from the public dock-icon-badger repository at a fixed commit (named in
  `badger.test.ts`): the base `samples/apps/Swirl.png`, the badge `samples/badges/beta.png`, and
  the tool's own `web/thumbs/<style>.png` for each style (192 px). Pillow is not needed.
- **Test:** vitest decodes the PNGs with `pngjs` (dev dependency), runs the TypeScript core in
  Node, resizes the result to 192 px with the same Lanczos, and compares it with the thumb. Where
  the reference used the SVG badge, the test pins the reference badge height.
- **Limit:** on premultiplied RGBA, at least 99.8 % of pixels differ by 8 or less (of 255) in each
  channel, a mean absolute difference of 0.2 or less, and no pixel more than 24 off. The 13 styles
  measure at least 99.82 %, at most 0.068 and at most 15. On a failure, the test writes a
  difference PNG for review.
- **Primitive tests:** the blur has its own test (the standard deviation of a blurred step edge
  equals the radius). Lanczos and the polygon fill have no separate golden test; the style goldens
  cover them.
- **Mutants:** change one curl constant (for example `ARC_MID`), the shadow opacity or the blur
  sigma; a golden or the blur test must turn red.
- The character text itself is drawn by AppKit and is not compared with Python. Its test checks
  only the size and position of the glyph box.

### Inputs and defaults

- **Base icon:** the default app's own icon (`classic`, `resources/build/icon.png`, 1024 px,
  already on the macOS grid), one of the other built-in app icons of Settings > Appearance
  (`watercolor`, `blue`: `app.asar.unpacked/resources/app-icons/` of the default app), or an
  uploaded image (`--icon-base <file>`). The registry keeps a built-in id, or `custom` for an
  upload; the userData keeps the upload as `profile-icon-base.png`. In the chooser, an upload
  goes through upstream's custom icon import first (`importIconBase`: PNG or JPEG, square, its
  size limits, then the macOS tile shape); the CLI puts the badge on that PNG. A refused upload
  shows upstream's reason under the base icons.
- **Badge:** optional. `--no-badge` gives the base alone (registry `{ kind: 'none', base }`), with
  the plain menu-bar glyph. An uploaded base with no badge is the `file` kind.
- **Uploaded badge:** PNG, JPEG, WebP or SVG, with any style.
- **Uploaded full icon:** PNG, JPEG or ICNS, used as it is (`--icon-file`, or `--icon-base <file>
  --no-badge`).
- **Default badge:** a badge source without a character (`orca profiles create` and `set-icon`
  without icon flags) gets the badge of the profile name (`defaultBadge`). The character is the
  first letter or digit of the name, in upper case; the word "Orca" does not count ("Orca - Work"
  gets "W"), unless the name has nothing else. When another profile uses it, the character is
  the first of "2" to "9", then "A" to "Z", that no other profile uses. The colour is one of the
  swatches (not the dark one), from a hash of the name. Default style: `ref-match`.
- **Character colour:** `#0f172a` for a character that a flag sets. `--icon-color <#rrggbb>` sets
  another one; the registry keeps it in the badge `icon` field as `color`. The swatches are
  `APP_PROFILE_BADGE_SWATCHES` (`app-profile-icon-files.ts`).
- **Older profiles:** a profile without `icon` in profiles.json (made before profile icons) gets
  the default badge once. At start, a profile app with no kept icon runs
  `orca profiles set-icon <id> --if-missing` in the background (`app-profile-missing-icon.ts`).
  `--if-missing` may run while the app runs, and does nothing for a profile with an icon. When it
  is done, the app sets its Dock tile and its menu-bar image from the new kept files.
- **Profile Manager:** the New dialog starts with the default badge of its name, and the badge
  follows the typed name until the user changes the icon. The preview shows the icon on a light
  and a dark Dock, and the menu-bar template (`menuBarPng` of `icon-preview`) on a light and a
  dark menu bar (the dark one inverts it, as macOS does).
- **One chooser:** the Profile Manager's New and Edit dialogs and Settings > Appearance > App icon
  (macOS desktop app) use the same chooser (`ProfileIconPicker.tsx`): the base icon (three
  built-in icons or an upload), the badge (none, a character or an image, with its colour and
  style) and the preview. The chooser has one fixed size (`ICON_PICKER_SIZE`, 420 x 684 px, and a
  260 px preview), so a change of base, badge or style moves nothing; longer text scrolls inside
  it. In Settings, a built-in base with no badge applies at once, as upstream's selector does; a
  badge or an upload waits for "Apply icon" (`appProfiles:setOwnIcon`, which runs
  `set-icon <own id> --while-running`); the app then sets its Dock tile and menu-bar image from the
  new kept files. A new badge in Settings starts from the first letter of the app's name
  (`defaultBadge` of the name, with no check against other profiles). Other platforms and web
  clients keep upstream's selector.
- **The default app:** `orca profiles set-icon default` keeps the icon in the default app's
  userData and records it as profiles.json `defaultIcon` (it makes profiles.json when there is
  none). The CLI sets no Finder icon: the app sets it with its Dock tile (`applyAppIcon`), as for
  a profile app. A kept icon shows when the
  appIcon setting is `classic`, so Settings saves `classic` with it. With no badge on a built-in
  base, the default app keeps upstream's behaviour: `--no-badge` removes the kept icon and
  `defaultIcon`, and the appIcon setting alone is the icon.

### Menu-bar template

Each icon change (create, `set-icon`, `icon-preview`) also makes a menu-bar template at 2x
(`app-profile-menu-bar.ts`): black pixels with alpha, 28 px high. It is the Orca tray glyph of the
default app (`app.asar.unpacked/resources/tray/orca-menu-barTemplate@2x.png`), then the badge
mark at the same height. The mark of a character is its alpha. The mark of a badge image is its
alpha times its darkness. An own icon file gives the icon alone (alpha times darkness), with no
glyph. With no glyph file, the template is the mark alone. The profile's userData keeps it
(`profile-menu-bar@2x.png`). On macOS, the tray of a profile app shows it as a template image,
else the plain glyph.

## 9. Ids, rename and remove

**The id is the user's** (owner, 2026-11-22). It gives the profile a fixed data path, and a
profile that the user removes with "Keep data" and creates again with the same id gets its old data
back. The create form and `orca profiles create --id` set it. Without `--id`, the CLI makes it from
the name; the form shows the same value and the user can change it.

**Id from the name:**

1. Remove the word "Orca" (any case).
2. Change each run of characters that are not `a-z 0-9` (after lower case) to one `-`.
3. Trim `-` at the two ends. An empty result becomes `profile`.

"Orca - New Profile" becomes `new-profile`. A bundle id cannot contain `_`, so ids use `-`.

**Id rules.**

- Pattern `^[A-Za-z0-9][A-Za-z0-9-]{0,31}$`. An id keeps the case that the user types.
- Every id must be unique when case is ignored, because the default APFS volume and bundle ids
  ignore case.
- `default`, `all` and `manager` are reserved.

**Name.** It starts as "Orca - New Profile", then "Orca - New Profile 2", 3, and so on. The name
must be unique, and is also the `.app` file name, so it cannot contain `/` or `:`.

**Rename** changes the name only: rename the `.app`, as a Finder rename does, and write the
registry. The profile must quit first. The id, the bundle id, the userData and the signed bundle
contents do not change (owner, 2026-11-23: no new signature after create). So TCC and the Keychain
do not ask again. Finder and the Dock show the file name; `CFBundleDisplayName` keeps the first
name.

**Rename in Finder** (owner, 2026-11-22). The user can rename a profile app in Finder. Only the
file name changes, so the id, the bundle id, the data, the settings and the serve service stay:

- Identity comes from the bundle: `OrcaAppProfileId` in Info.plist gives the id, and the id gives
  the data folder. Orca shows the file name as the profile's name. Info.plist does not change,
  because a change breaks the signature (`CFBundleDisplayName` keeps the old name).
- Each reader of the registry path (list, Profile Manager, Open, rename, remove, `--profile` for
  serve and open) finds the app by its embedded id: the registry path, or the app in the same
  folder with that id.
- At start, the profile app writes its new path and name to the registry and to Orca's own serve
  unit. It installs and starts no service: the app starts the service at quit, and launchd then
  reads the rewritten unit.

**Recreate.** "New profile" with an id that has a data folder already (for example after the
default app moved, or after Remove with "Keep data") uses that folder again. The marker file in it
confirms the id: a marker with another id (a case change) stops the create. The form says so
before it creates the app, and the result has `adoptedData: true`.

**Change of id after creation** is not in this design. A new bundle id loses the notification
settings, the TCC grants and the Keychain access, and the userData must move.

**Remove** (owner confirmed):

1. Ask the profile to quit (a new runtime call over its socket; else SIGTERM to its pid). Stop and
   remove its serve service, if it has one.
2. Move the `.app` to the Trash.
3. Move the userData folder (with its `orca-home`) to the Trash, unless the user selects "Keep data".
4. Remove the registry entry.
5. Unregister the app from Launch Services (`lsregister -u`), and run `tccutil reset All <bundleId>`.
   Its Keychain item "orca-<id> Safe Storage" stays with "Keep data", else Orca deletes it, and
   the temporary item of a stopped handoff (section 7).
6. If the profile handled `orca:` URLs, set the mode to `ask`.

## 10. Decisions and remaining unknowns

**Decided by the owner (2026-11-20):** the thin bundle, signed ad hoc on the Mac (the Chrome way);
complete isolation, with agent sign-ins per profile; one serve per profile, each with its own port in
the profile editor; the Profile Manager inside the default app's bundle; the states "Running",
"Running in background" and "Stopped"; the "Copy settings from:" dropdown (settings only); terminal
host H2; profiles keep "Open With"; no "Repair" in v1 (recreate with the same name); the old version
in Finder is accepted; all Orca apps restart for an update; `--profile` before the command with
`ORCA_PROFILE`; Remove to the Trash with "Keep data"; the top-level Profiles menu; the TypeScript icon
port; the approved mocks; nightly first. `Orca Computer Use.app` is shared in v1.

**Unknowns that the prototype answers** (U1 to U7 in slice 1, U8 in slice 3). Each has the action if
the answer is no.

| #   | Unknown                                                                                                                                                                                                                                                 | If no                                                                                                                                                                                                                                                                                                                                                                                                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| U1  | Does macOS 14, 15 and 26 launch a bundle whose links point outside it, and do notifications and TCC accept it? (Signing and `--verify` pass; `--verify --strict` fails.)                                                                                | Option a (clone), with lost grants at each update.                                                                                                                                                                                                                                                                                                                                                            |
| U2  | Does `open -a <app> <url>` deliver `open-url` to a bundle that does not claim `orca:`?                                                                                                                                                                  | A runtime call over the target's socket.                                                                                                                                                                                                                                                                                                                                                                      |
| U3  | Does App Management prompt when Orca writes or changes a profile bundle?                                                                                                                                                                                | Write the new bundle to a temporary path and swap it with a rename; accept one prompt.                                                                                                                                                                                                                                                                                                                        |
| U4  | Do the helper copies start and connect, and does the smoke test pass through the links (`process.resourcesPath`, terminal, agent, browser, computer use, `orcad` template, CLI)?                                                                        | Fix the code that compares real paths; else option a.                                                                                                                                                                                                                                                                                                                                                         |
| U5  | Are `CodeResources` and the cdhash the same after the default app is replaced by a newer build with the same Electron version, with the TCC grant and the Keychain access kept?                                                                         | Grants are asked again at each update; tell the owner.                                                                                                                                                                                                                                                                                                                                                        |
| U6  | Chromium's peer requirement check for Mach port rendezvous (`kMachPortRendezvousValidatePeerRequirements` is on; its enforcement is off today). If a later Electron turns enforcement on, an ad-hoc browser process with Developer ID helpers can fail. | Sign the helper copies ad hoc too, with ids under the profile's id (sound: the check compares the helpers with the browser process's own requirement, Chromium `process_requirement.cc:447-459`); or turn the enforcement feature off with `--disable-features`, beside `DISABLED_CHROMIUM_FEATURES` (`configure-process.ts`). The `templateKey` rebuild after an Electron upgrade runs the smoke test again. |
| U7  | Does the profile variant of the notification helper report the profile's own setting? Which Keychain prompt does an ad-hoc profile get for its new item?                                                                                                | Report "unknown" for the profile; accept the prompt once.                                                                                                                                                                                                                                                                                                                                                     |
| U8  | Slice 3: does Launch Services open `orca:` links in the nested Profile Manager after `lsregister -f` and the handler setting, and does Gatekeeper accept the nested app in a quarantined download?                                                      | Move it to `Contents/Helpers`, else to `~/Applications/Orca Profiles/` as a thin bundle.                                                                                                                                                                                                                                                                                                                      |

## 11. Phased plan

Each slice is one PR on the nightly line (`nightly/profiles`) with its own tests. The product is
done only after slice 2 (isolation).

| Slice              | Content                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Done when                                                                                                                                                                                                                                                                                                                                                            |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Proof           | Main process: read `OrcaAppProfileId` and the marker, set userData, runtime identity, updater off, TCC watch prefix match. Release: the profile variant of the notification helper in `profile-template`. Terminal host H2: the source from the default app (real path), the check against the host's own requirement. A hidden local command `orca profiles create <name>`: the thin bundle (copies, links), `Info.plist` by `plutil` (no `CFBundleURLTypes` or `ElectronAsarIntegrity`), ad-hoc signatures, `lsregister -f`, the marker, the registry. | Two profiles run at the same time, each with its own Dock icon and badge, and its own entry in System Settings > Notifications. A notification from each shows its own name, and a click opens the right app. Terminals survive a restart of the profile. U1 to U7 are answered and recorded on macOS 14, 15 and 26. If U1 fails, change to option a before slice 2. |
| 2. Isolation       | `ORCA_HOME_DIR` for every `~/.orca` site and the hook commands; the per-profile Keychain item (pre-ready name); per-profile agent config folders (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GROK_HOME`).                                                                                                                                                                                                                                                                                                                                                       | Two profiles signed in to different Linear, Jira and agent accounts do not see each other's sign-ins, cookies or keys.                                                                                                                                                                                                                                               |
| 3. Profile Manager | The nested "Orca Profile Manager" app (release build) and Profile Manager mode. UI from the approved mocks: list with the three states and "Open" (default profile too), New profile and Edit (name, id, port, "Copy settings from:"), rename, remove, recreate with the same name. The top-level "Profiles" menu. The update rule ("Restart all Orca apps to update": profiles and their serve services; `templateKey` rebuild). U8, and Gatekeeper on a quarantined download of the whole app.                                                         | A profile is created, edited, removed and recreated from the Profile Manager. An update of the default app restarts the running profiles and their serve services, and their grants stay.                                                                                                                                                                            |
| 4. Icons           | TypeScript `ref-match` and the character badge; then style selection, uploaded badge, uploaded full icon; `.icns` writer; golden tests against dock-icon-badger output.                                                                                                                                                                                                                                                                                                                                                                                  | The default icon matches the Python `ref-match` output within the limit.                                                                                                                                                                                                                                                                                             |
| 5. CLI and serve   | `--profile` and `ORCA_PROFILE`, `orca profiles list`, `orca open` per profile, serve and serve service per profile from the profile's executable on the profile's port, the profile app's own stop and start of its service.                                                                                                                                                                                                                                                                                                                             | `orca --profile work chat list` reads "work". `orca --profile work serve` serves "work" on its own port, beside the default profile's serve.                                                                                                                                                                                                                         |
| 6. URL             | The Profile Manager as the `orca:` handler, the two modes, the chooser, forwarding of every `orca:` URL, the target's handling of every `orca:` URL.                                                                                                                                                                                                                                                                                                                                                                                                     | An `orca:` link opens in the selected profile, or only the chooser shows. The default app's main window does not open.                                                                                                                                                                                                                                               |

Not in this design: Linux and Windows, a change of id after creation, "Repair" of a profile after the default app moves.

## 12. Slice 1 results

Measured on 2026-11-21 on one Mac with macOS 27.2 (build 26B123), Apple silicon. Branch
`nightly/profiles`. macOS 14, 15 and 26 are not tested.

**Test setup.**

- The default app is a local nightly build (`1.4.264-daily.202611181832-dlux.profiles.1`, Electron
  43.8.10). It is not a release build. electron-builder signed the app, its frameworks and its helper
  apps with a local self-signed certificate (no team, no hardened runtime). The terminal host and the
  notification helpers are ad hoc. A release has a Developer ID signature instead. So the profile ran
  ad hoc on code with another identity, as in a release, but not with a Developer ID.
- The build has no `orcad` template, so `orca serve` runs on Electron.
- Two profiles, "Work" and "Home", in a test folder. `ORCA_PROFILES_ROOT` and
  `ORCA_PROFILES_APPS_DIR` select the test folders; `orca profiles create --pin-root` also writes
  `OrcaAppProfilesRoot` into the profile's `Info.plist`.
- The apps ran with a test `HOME`. It holds one link, `Library/Keychains`, to the user's keychains.
- No GUI input was possible in the session (no clicks), so steps that need a click are not done.

**Bundle.** A profile bundle is 1.3 MB on disk with links. `codesign --verify` passes and
`codesign --verify --strict` fails ("invalid destination for symbolic link"), as expected.
`CodeResources` records each link as its target path. The helper copies keep their signatures.

| #   | Answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Evidence                                |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| U1  | Yes, on macOS 27.2: the bundle with outside links launches. Work and Home ran as two foreground apps with their own bundle ids, Dock tiles and windows titled "Work" and "Home". Notifications and TCC: not measured (the notification permission request needs a closed onboarding, which needs a click).                                                                                                                                                                                                                                                                                                                                                                                                                                            | `lsappinfo`                             |
| U2  | Yes. `open -a Work.app orca://skills/share/<id>` delivered `open-url` to Work, which does not claim `orca:`. Work moved to its Skills page.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | window captures before and after        |
| U3  | Not tested.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | —                                       |
| U4  | **No with a linked framework.** With `Electron Framework.framework` as a link, every child process (GPU, network service, renderer) stops at once with `EXC_BREAKPOINT` in `ElectronMain`, and the app exits with "GPU process isn't usable". **Yes with a cloned framework.** With an APFS clone of the framework (`cp -c`, about no extra disk) and no other change, the GPU, utility and renderer processes start and the window renders. `orca --profile work status` reaches Work. In Work's terminal, `ORCA_USER_DATA_PATH` is the profile folder, `orca` is `Work.app/Contents/Resources/bin/orca`, and `orca status` names Work's pid. The updater reports "updater-unavailable". Browser, computer use and the `orcad` template: not tested. | crash reports, process list, CLI output |
| U5  | Yes. The default app was replaced by `…profiles.2` (same Electron, same small executables, new `app.asar`). Work's cdhash, `codesign --verify` and `CodeResources` did not change. Work started on version `.2`, used its existing Keychain item and showed no prompt. TCC grant: not measured.                                                                                                                                                                                                                                                                                                                                                                                                                                                       | cdhash, `cmp`, Keychain item dates      |
| U6  | The case with helpers of another identity than the ad-hoc browser process starts and connects (Electron 43.8.10). A Developer ID case is not tested.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | process list                            |
| U7  | Notification helper: each profile's helper reads its own bundle's record (Work and Home: `not-determined`; the installed stable app: `denied`). The toggle check needs a click: not done. Keychain: a profile makes its own item `orca-<id> Safe Storage` with **no prompt**. After the profile's cdhash changed (it was signed again), the item asked for the **login keychain password** ("Work wants to use your confidential information stored in "orca-work Safe Storage" in your keychain", Always Allow, Deny, Allow), and the window stayed empty until an answer. A rebuild at an Electron upgrade changes the cdhash in the same way.                                                                                                      | dialog capture                          |

**Changes from these results (in slice 1).**

- The thin bundle clones `Electron Framework.framework` with `cp -c` (option T with one clone). The
  other frameworks stay links. The clone changes only when Electron changes, so it is part of the
  `templateKey` rebuild (section 7) and U5 still holds.
- Terminal host H2 finds the default app through the real path of `Contents/Resources/app.asar`,
  because the framework is no longer a link. With the linked framework, H2 worked: the profile ran
  the default app's host copy under launchd from `<userData>/daemon-host/macos/`. With the cloned
  framework and the old lookup, terminals fell back to the in-process path. The new lookup and the
  survival of terminals over a profile restart are not tested in the app yet.

**Finding: a profile's serve service wrote the shared agent configs.** `orca serve service install`
loads the LaunchAgent at once, with `PATH` and `ORCA_USER_DATA_PATH` only. launchd gives the job the
login `HOME`. For about 2 s, before the test changed the unit, the profile's server ran with the real
home and installed the managed agent hooks there: `~/.claude/settings.json`, `~/.grok/hooks/orca-status.json`
and two files in `~/.orca/agent-hooks/`. Cause: the service did not carry the profile's environment,
and a profile app installed agent hooks into shared folders. Fix in slice 1:

- `orca serve service install` for a profile (its userData has the marker) writes `HOME`,
  `ORCA_HOME_DIR`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GROK_HOME` and `ORCA_PROFILES_ROOT` of the
  caller into the unit.
- A profile app, and every process that serves a profile's userData (also `orcad`), writes nothing
  to the shared agent folders until the isolation slice gives each profile its own folders. One
  check, `isAppProfileRuntime()`, stops: the managed hook install, refresh and removal; the Codex
  hook reconcile (`~/.codex/hooks.json`, the approvals in `config.toml` and the Codex script in
  `~/.orca/agent-hooks`), which runs at app start, in `orcad` and for each native terminal; the
  Claude agent view (`~/.claude/keybindings.json` and its markers); the OpenCode status plugin
  refresh; the Claude Code theme sync; and the uninstall of the shared hooks, plugins,
  `~/.orca/agent-hooks` and the `orca` command (the uninstall reports them as kept for the
  default app).
- A profile app writes its marker at start when it is missing, so `orcad` and the CLI find the
  profile.
- `orca profiles create` started from a profile's `orca` finds the default app through the
  profile's `app.asar` link, so it does not nest the bundle id. It writes `OrcaAppProfilesRoot`
  only with the hidden test flag `--pin-root`, never from an inherited `ORCA_PROFILES_ROOT`.
  An id has only `a-z`, `0-9` and `-`, so two names cannot share a bundle id. It writes the
  marker before the app is in place, and removes the app when registration fails.

- A profile app takes only its own folder. With `--user-data-dir`, the folder must carry the
  profile's marker; else the app stops. It writes its marker only into its own folder. `orca
  --profile <id> serve` and `orca open` start the target's own app: the profile's app, or the
  default app for `default`.

**Isolation (slice 2, in this PR).** Each profile has its own home folders under
`<userData>/orca-home`. The variables below are set in the process environment before any module
reads a path: by the main bundle's banner (Rolldown loads shared chunks before the entry's first
import, so an imported module is too late; `config/build-plugins/app-profile-homes-banner.ts`), by
the first module of the `orcad` bundle entry (esbuild keeps import order in one file), and by the
CLI's `--profile` selection. Terminals, serve, `orcad` and agent launches inherit them; a profile's
serve LaunchAgent carries them too. A profile sets all of them to its own folders, also when the
user set a value before the profile started. The default app removes only a profile's values: a
value under a profile's `orca-home` folder (its userData has the profile marker), and always
`ORCA_HOME_DIR`. It keeps every other value. The path helpers then honour a value only when it lies
under `ORCA_HOME_DIR`, so they read no file. Path code is lazy: a static test fails on a helper call at module load.

Known limit: a shell startup file that exports one of these variables overrides the profile's
folder in that profile's terminals.

| Variable               | Profile folder            | Moves (each CLI's docs or source)                                                                                             |
| ---------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `ORCA_HOME_DIR`        | `orca-home`               | `~/.orca`: credentials, API keys, cookies, hook scripts, host terminal policy, keybindings, theme sync, the hook install lock |
| `CLAUDE_CONFIG_DIR`    | `orca-home/agents/claude` | Claude Code settings, hooks, sessions, plugins, `.claude.json`, `.credentials.json`, and its Keychain entry                   |
| `CODEX_HOME`           | `agents/codex`            | Codex `config.toml`, `auth.json`, history, logs                                                                               |
| `GROK_HOME`            | `agents/grok`             | Grok Build config, auth, sessions, skills, plugins, logs                                                                      |
| `COPILOT_HOME`         | `agents/copilot`          | Copilot CLI settings, auth, sessions, hooks                                                                                   |
| `HERMES_HOME`          | `agents/hermes`           | Hermes config and user data                                                                                                   |
| `KIMI_CODE_HOME`       | `agents/kimi-code`        | Kimi Code config, sessions, logs, OAuth                                                                                       |
| `KIRO_HOME`            | `agents/kiro`             | Kiro agents, prompts, skills, settings, sessions                                                                              |
| `OPENCLAW_STATE_DIR`   | `agents/openclaw`         | OpenClaw config, credentials, sessions, logs                                                                                  |
| `MIMOCODE_HOME`        | `agents/mimocode`         | MiMo Code config, data, state, cache                                                                                          |
| `GEMINI_CLI_HOME`      | `agents/gemini`           | Gemini CLI config and storage: Gemini makes its `.gemini` folder in this one                                                  |
| `QWEN_HOME`            | `agents/qwen`             | Qwen Code global config and runtime data                                                                                      |
| `QODER_CONFIG_DIR`     | `agents/qoder`            | Qoder CLI user config                                                                                                         |
| `CODEBUDDY_CONFIG_DIR` | `agents/codebuddy`        | CodeBuddy config, history, runtime data                                                                                       |
| `CLINE_DIR`            | `agents/cline`            | Cline CLI config, providers, sessions, logs                                                                                   |

Every Orca site that builds one of these folders goes through `app-profile-homes.ts`
(`orcaHomeDir()`, `defaultAgentHomeDir()`, `defaultClaudeJsonPath()`), and the Codex home path
(`getSystemCodexHomePath()`) follows `CODEX_HOME` from the profile. A static test fails when a raw
`homedir()` path, an `os.homedir()` path to `.claude.json` or a `$HOME/.<agent>` template for one
of these folders appears outside the helpers, unless the line reads the folder's variable first.
It also flags a home held in a name (`join(home, '.codex')`) and `app.getPath('home')`. Its
allow-list names each exception and its reason (WSL guest and other hosts' homes, Antigravity,
test harnesses, binary folders, `orcad`'s data folder, the frozen hook command forms). Skill
discovery, skill install roots (Gemini through `GEMINI_CLI_HOME`, CodeBuddy through
`CODEBUDDY_CONFIG_DIR`) and the workspace trust writers (Codex, Copilot, Qoder, Kimi, Qwen) take the
launch's variable, else the profile's folder.

The Keychain item is per profile: the profile start sets the name `orca-<id>` before ready, so
Electron uses "orca-<id> Safe Storage".

**Agents that stay on the real home.** These have no folder variable, or Orca rewrites the variable
per pane, or the folder moves only with XDG variables that would also move git and other tools:
Pi, OMP and Prime Agent (`PI_CODING_AGENT_DIR`, `PRIME_AGENT_CODING_AGENT_DIR`: Orca sets them per
pane), OpenCode (`OPENCODE_CONFIG_DIR` only adds a folder; config and data follow
`XDG_CONFIG_HOME` and `XDG_DATA_HOME`), Cursor (`CURSOR_CONFIG_DIR` moves only
`cli-config.json`), Antigravity, Devin, Factory, Rovo Dev, Amp, JCode, Zcode and DSH. For them, the
`isAppProfileRuntime()` checks stay the only guard: a profile installs, refreshes and removes no
hook, plugin or config of theirs.
The one exception is workspace trust: a profile that launches Cursor or Antigravity adds the
workspace to their trusted folders in the real home, as the default app does. The write adds a
trusted folder, and on worktree removal removes only the entries it added. That agent reads the
real home in a profile too.

**Safety model.** The per-profile folders are the first guard. The `isAppProfileRuntime()` checks
on each writer are the second one: a profile still installs no managed agent hooks. The hook
command forms keep `${HOME-}/.orca` (the Codex form is frozen bytes that Codex approves by hash),
so a later change that turns hooks on in a profile must first give the commands an
`ORCA_HOME_DIR` form.

Tests: the vitest real-home write guard also refuses writes to `~/.grok` and to the folders
that a profile's terminal exports, and it clears those variables before each test file.

**Other findings.**

- The floating workspace uses Electron's native home path; it is a working folder, not a config
  folder. Keybindings now follow `ORCA_HOME_DIR`.
- The profile apps show macOS "App Running in Background" notices for Work and Home (their terminal
  host jobs).
- The main window loads `app.asar` from the default app's real path.

**Not tested.** macOS 14, 15 and 26; notification entries, banners and clicks; the notification
toggle; TCC prompts and grants; U3; the serve service stop and restart by the app; the "Stop the
server and open" dialog; terminals over a profile restart; the browser, computer use and `orcad`.

## 13. Slice 3 status

Done on `dlux/profile-manager` and `dlux/profile-manager-app`:

- CLI: `orca profiles create <name> [--id] [--port] [--settings-file]`, `rename <id> --name`,
  `set-port <id> --port`, `remove <id> [--keep-data]`, `list [--json]`, `manager`. Recreate with
  the same id adopts kept data.
- The nested `Orca Profile Manager.app` (section 4). `afterPack` in
  `config/electron-builder.config.cjs` makes it with
  `config/scripts/desktop-distribution/macos/macos-profile-manager-app.cjs`, after all other
  resources: the `Info.plist` changes (no `CFBundleURLTypes`, no `CFBundleDocumentTypes` yet), a copy
  of the main executable with its own UUID, copies of the helper apps and of the Electron framework,
  and the relative links. It signs the copies (`--deep`) and then the nested bundle with the release
  identity. electron-builder does not sign the nested app again (`signIgnore`), so its walk does not
  follow the links into the outer bundle.
- Profile Manager mode (`src/main/app-profiles/profile-manager-app.ts`): in the nested app, before
  the app's preflight, the main process takes the userData `Orca Profiles/.manager`, the name
  "Orca Profile Manager" and Electron's single-instance lock. It shows only the Profile Manager
  window and a menu bar with the app, Edit, Profiles and Window menus. It quits when the window
  closes. It starts no main window, runtime, agents, serve or updater, and takes no profile lock.
- "Profiles > Profile Manager…" in every app and `orca profiles manager` run `open -a <nested app>`.
  `open` starts one instance and brings it to the front after that. A build without the nested app
  (a dev run, `pnpm dev`) shows the Profile Manager window of the app, as before. In the Manager app,
  "Profile Manager…" shows its own window.
- The Profile Manager (list, New profile, Edit, Remove): the list with the three states and
  "Open" (default app too), New profile (name, id, port, "Copy settings from this app"), Edit (name,
  port, Start at login), Remove with "Keep data". Changes run the
  app's own `orca profiles … --json`. In the Manager app, that `orca` finds the default app through
  the links, and no row is "this app".
- The top-level Profiles menu: each app with its state, a check mark on the current app, and
  "Profile Manager…". It follows `profiles.json` and app activation.
- The copied settings apply once at the first start of the new profile.
- A rename in Finder keeps the profile (section 9).
- "Start at login" (owner, 2026-11-22): a switch in Settings > General of every Orca app, for that
  app's own profile, and a check box on each row of the Profile Manager. It installs or removes
  the profile's own serve service (`orca --profile <id> serve service install --port <port>
  --command <default app>/Contents/Resources/bin/orca`); the data stays. The Profile Manager is not
  needed for it. A failed `launchctl` step shows its error.
- "Port" (owner, 2026-11-24): in Settings > General next to "Start at login", the saved port of the
  app's own profile, also in the default app (`defaultPort`). Section 4 gives the rules.

Changes from this design:

- The Manager app has a copy of the Electron framework, not a link (section 4): +289 MB on disk,
  about +119 MB in the zip and the dmg.
- "Copy settings from:" is not in the Manager app: it has no settings of its own. The fallback
  window copies from the app that shows it. A dropdown needs a reader of another app's settings.
- The Manager app has the default app's icon, and the menu bar shows the default app's
  `CFBundleName` (the helper apps are found by that name).
- The Manager app does not claim `orca:` yet (slice 6).
- Remove refuses while the profile runs. It does not ask the profile to quit.
- Ids use `-`, not `_` (section 9).

Checked: unit tests for the nested layout, Profile Manager mode, the menu item and the CLI. A
release build (`--mac dir --arm64`, Developer ID signature, 2026-11-23): the nested app has its own
bundle id and `OrcaAppRole`, no `orca:` claim, a real framework copy, and every link resolves inside
the outer app. The outer app passes `codesign --verify --deep --strict`. The nested app passes
`codesign --verify` and has the release team id. The nested executable, run as Node, finds the outer
app as the default app. Sizes: outer app 980 MB, nested app 277 MB. Not checked: the nested app's window and menu in a GUI run, U8 (Launch Services
and `orca:`), Gatekeeper on a quarantined download of the zip or dmg.

Not done yet: U8, the icon picker (slice 4 supplies the icons), the `orca:`
section (slice 6). The update rule is built as section 7 says (quit, not restart).
