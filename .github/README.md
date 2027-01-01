# Orca @dLux

Orca @dLux is a fork of [Orca](https://github.com/stablyai/orca), the IDE for parallel
agentic development. It installs beside official Orca, and it shares the official Orca
profile. Use one of the two apps at a time.

## Download

Get the app from the [releases](https://github.com/dluxhu/orca/releases). The app updates
itself from the same releases.

The releases are for Apple Silicon (arm64) Macs only. Since 1.4.292-dlux.1 the app is signed with
a Developer ID and notarized by Apple, so it opens like any downloaded app. On the first start,
macOS asks once to let Orca @dLux use the "orca Safe Storage" Keychain item: select **Always Allow**.

## How it is different from official Orca

|                              | Official Orca            | Orca @dLux                                 |
| ---------------------------- | ------------------------ | ------------------------------------------ |
| App name                     | Orca                     | Orca @dLux                                 |
| Bundle id                    | `com.stablyai.orca`      | `com.stablyai.orca.dlux`                   |
| Updates from                 | `stablyai/orca` releases | `dluxhu/orca` releases                     |
| Settings, sign-ins, projects | its profile              | the same profile and the same Keychain key |

On the first start, macOS asks if Orca @dLux can use the "orca Safe Storage" Keychain item.
Select **Always Allow**. Then your stored sign-ins work in both apps.

## Patches

Features:

- **Claude Code chat mode.** Turn Claude Remote Control on and off in a chat tab, and resume a Claude session by its id as a chat ([#3](https://github.com/dluxhu/orca/pull/3)).
- **Mention chats and terminals.** Type `@` in a chat to mention another chat or terminal of the same host ([#10](https://github.com/dluxhu/orca/pull/10)).
- **Mention chats on other hosts.** The `@` menu also lists the chats and terminals of the host's saved environments, and the agent gets the `--environment` to reach them ([#29](https://github.com/dluxhu/orca/pull/29)).
- **Open a mentioned chat.** In a sent message, a click on a mention chip opens that chat or terminal ([#42](https://github.com/dluxhu/orca/pull/42)).
- **Quote chips.** "Add to chat" quotes show as chips; type a comment right after each chip, on its line; a click jumps back to the quoted text and highlights it ([#12](https://github.com/dluxhu/orca/pull/12)).
- **Shorter long quotes.** A long quote of a recent reply in the same chat goes to the agent shortened, since the agent has that reply already; the chat still shows the full quote ([#31](https://github.com/dluxhu/orca/pull/31)).
- **Back to the quote.** After a quote chip jumps to its source, Back returns to the quote and Forward goes to the source again ([#26](https://github.com/dluxhu/orca/pull/26)).
- **Chips in a bot item's Activity.** In a bot item's Activity, your comments show quotes and chat or terminal mentions as chips, as in chat: a quote chip shows the quoted words in the Activity, and a mention chip opens that chat or terminal on the bot's host ([#58](https://github.com/dluxhu/orca/pull/58)).
- **Find a chat by its name.** In a chat, `@` and the start of a chat's name lists that chat as "Bot › Chat" under the matching bots, without typing the bot's name first ([#65](https://github.com/dluxhu/orca/pull/65)).
- **Show raw.** A "Show raw" button in a chat's title bar opens a panel with the exact messages sent to the agent and what comes back. A {} button under each reply opens the panel at that reply's entries and highlights them; a second click closes it ([#33](https://github.com/dluxhu/orca/pull/33)).
- **Sender names across Orcas.** The "Message from" card of mail from a chat on another Orca names that chat, and a click on it opens the chat on its Orca ([#41](https://github.com/dluxhu/orca/pull/41)).
- **Time passed in the usage format.** The status bar usage format (Settings > Appearance > Usage format) has `{5h.time%}`, the share of the window already passed (or still left, when usage percentages show Remaining), and `{5h.total}`, the window length, also for `7d`, `fable` and `30d`. For example, `{5h} of {5h.time%} {5h.reset}` shows "45% of 60% 2h" ([#55](https://github.com/dluxhu/orca/pull/55)).
- **Bot folder count.** A bot folder in the sidebar shows how many of its bots need you only while it is folded; open, its rows show their own counts.
- **Unsent drafts.** With Settings > Appearance > Sidebar > "Mark unsent drafts" on (off by default), a pencil marks each chat, session or bot with a draft you have not sent; a closed group shows it for the chats inside ([#79](https://github.com/dluxhu/orca/pull/79)).
- **Local webhooks.** A bot's webhooks work without an Orca account: Settings > Automations > Local webhooks turns on a listener on this computer's own port (pick the interface and the port; an optional Public URL, for example a NetBird or Tailscale address, is what Copy URL gives). Each webhook has its own key, in the URL or as a Bearer token; calls run the bot's automation as Orca Cloud webhooks do ([#57](https://github.com/dluxhu/orca/pull/57)).
- **Stop idle background agents.** A chat with no tab, such as a bot's background run or a worker, stops its agent once it has been idle for Settings > Chat > Behavior > "Stop idle background agents after" (15 minutes by default), to free memory. Home Chats, and chats that are working or waiting on a reply, keep theirs; the next message starts the agent again ([#63](https://github.com/dluxhu/orca/pull/63)).
- **Move a bot.** `orca bot move`, or a bot's Settings › Computer › Move, moves a bot to a paired computer. You confirm on a card in the bot's chat. The bot's files, items, open work, held mail, scheduled automations and chats (Claude, Codex, Grok, Droid, pi, omp and Kimi) go with it in an encrypted package; the old bot stays as "(old)" and only answers questions ([#64](https://github.com/dluxhu/orca/pull/64)).
- **Export and import a bot.** `orca bot export <bot> --out <file>` puts a bot's memory, skills, tools, scheduled automations, open items and a summary of its Home Chat in a file, and `orca bot import <file>` makes it again on another Orca, with its automations paused. `--dry-run` shows what comes in first. It takes known secrets out, but look at the file before you share it ([#71](https://github.com/dluxhu/orca/pull/71), upstream PR [#73713](https://github.com/stablyai/orca/pull/73713) by gsxdsm). With `--full` the export holds everything, chats and closed items too. For both, `--key-file <file>` encrypts the export; the key in that file opens it and can't be recovered ([#72](https://github.com/dluxhu/orca/pull/72)). Both are also in the app: Bot settings > Computer > Export, and New bot > From an exported file ([#73](https://github.com/dluxhu/orca/pull/73)).
- **Nothing folds in a bot item's Activity.** An answered question shows whole, with its context, the question and your answer, and older comments show in full instead of 3 lines ([#70](https://github.com/dluxhu/orca/pull/70)).
- **Stable channel.** A fork build (`<upstream version>+dlux.N`) is a stable build and newer than its upstream version, and the release channel switcher lists only Stable. The fork's Nightly ended when upstream stopped its daily builds ([#38](https://github.com/dluxhu/orca/pull/38)).
- **App profiles.** `orca profiles create <name>` makes a separate app with its own data, sign-ins, `~/.orca` and agent folders, beside the default app ([#43](https://github.com/dluxhu/orca/pull/43)).
- **Profile Manager.** An app inside Orca (Profiles > Profile Manager...) lists, opens, makes, edits and removes profiles. You set the id; a profile removed with "Keep data" gets its data back when you make it again with the same id. A rename in Finder keeps the profile. Start at login is in Settings > General and on each Manager row; it changes only the login item, and a running app or server keeps running. A row whose app does not run has "Start background service" or "Stop background service". Open it with Profiles > Profile Manager... or Shift+Cmd+P. The plain app is "Default" ([#46](https://github.com/dluxhu/orca/pull/46), [#47](https://github.com/dluxhu/orca/pull/47)).
- **Profile icons.** Each profile app gets an icon with a badge: a character, an image or your own icon file. By default, the character is the first letter of the profile name (without "Orca"), in a colour from the name; a profile made before profile icons gets it at its next start. The menu bar of a profile app shows a black-and-white version of its icon next to the Orca glyph. There are 14 badge styles, and the style picker opens at once with ready-made previews. The character can have a colour: one of 6 swatches or your own (`--icon-color`). Pick it in the Profile Manager or with `orca profiles set-icon`. An icon change or a rename keeps the code signature, so macOS does not ask about the Keychain again ([#45](https://github.com/dluxhu/orca/pull/45), [#48](https://github.com/dluxhu/orca/pull/48), [#50](https://github.com/dluxhu/orca/pull/50)).
- **One icon chooser.** Settings > Appearance > App icon and the Profile Manager have the same icon chooser: a base icon (Classic, Watercolor, Blue or your own image) and an optional badge (a character or an image, with its colour and style), with a preview in the Dock and the menu bar. In Settings it changes the icon of this app: the default app or this profile. With no badge, the default app keeps the upstream App icon setting ([#59](https://github.com/dluxhu/orca/pull/59)).
- **Updates from the default app only.** Only the default app installs updates. A profile app checks for updates and opens the default app, which asks to close the running profile apps (Quit Completely) and installs once they are all closed ([#69](https://github.com/dluxhu/orca/pull/69)).

Fixes:

- A chat that is refused before it starts names the reason, not an unknown outcome ([#14](https://github.com/dluxhu/orca/pull/14)).
- A chat adopts a Claude conversation that moved into its workspace after it started elsewhere ([#17](https://github.com/dluxhu/orca/pull/17)).
- The macOS `orca` command starts the app even when its executable is not named "Orca" ([#18](https://github.com/dluxhu/orca/pull/18)).
- Register says when it replaces the `orca` command link of another Orca app ([#19](https://github.com/dluxhu/orca/pull/19)).
- Quit Completely stays quit when "Restart service at login" is on; Orca still starts at the next login ([#68](https://github.com/dluxhu/orca/pull/68)).
- A server in a container starts again after its container was killed; a second server on the same data is still refused ([#76](https://github.com/dluxhu/orca/pull/76)).
- An update no longer makes macOS ask for the Keychain again in each profile app, and an answer that comes late still opens your saved sign-ins ([#43](https://github.com/dluxhu/orca/pull/43)).
- A profile app that ran on through an update offers one restart and comes back by itself ([#69](https://github.com/dluxhu/orca/pull/69)).
- `orca computer` works: the macOS Computer Use helper trusts the Orca @dLux apps (the default app and profile apps).

[docs/fork/PATCHES.md](../docs/fork/PATCHES.md) has the release order and the upstream state of each patch.

## How the fork is kept

`main` is a copy of upstream. Each patch is its own branch on the newest upstream stable release. When a release is
necessary, it squash-merges the patch branches onto the newest upstream stable release, with no wait.
`release/latest` shows the newest release. Open pull requests against `upstream-stable`.

[docs/fork/PATCHES.md](../docs/fork/PATCHES.md) lists every patch and the release steps.

## License

MIT, the same as upstream Orca. See [LICENSE](../LICENSE).
