# Orca @dLux patches

The "Orca @dLux" fork carries a small set of patches on top of upstream
[stablyai/orca](https://github.com/stablyai/orca). This file lists them, and the release
script reads its "Release order" list.

## Maintenance model

- `upstream-stable` points at the newest upstream stable tag (`vX.Y.Z`, not a prerelease).
  Patch branches are based on it, and fork PRs target it.
- `main` mirrors upstream `main`. It only fast-forwards; it has no fork commits. A patch
  moves to a branch on `main` only when it is submitted to or approved by upstream.
- Each patch is its own branch. Nothing merges in the fork. Patch branches stay open.
- Upstream candidates come first in the release order. Fork-only patches come after them,
  except the upstream candidates stacked on a fork-only branch (the profile stack).
- Use normal commits. Do not amend or force-push. To update a branch, merge the new stable
  tag into it.
- Only `dlux/fork-setup` changes this file. Other branches keep their notes in their PR.
- A release is cut from the newest upstream stable tag whenever a release is necessary. There
  is no weekly limit and no wait for a newer tag. The version is `<upstream version>+dlux.<N>`:
  a build part, so a fork build ranks above its base (dlux, 2027-01-01). Releases before 1.4.329 have
  `-dlux.<N>`, which ranks below it.
- Turn on `git rerere` (`git config rerere.enabled true`), so a resolved conflict is reused
  in the next merge and in the release build.

## Release order

The release build adds these branches onto the upstream stable tag, in this order.

1. `dlux/launch-refusal-cause` - upstream candidate: a chat create refused before attach reports its reason, not an unknown outcome (#13).
2. `dlux/claude-adopt-cwd` - upstream candidate: adopt a Claude conversation that ran in the workspace after it started elsewhere (#13).
3. `dlux/cli-wrapper-exec` - upstream candidate: the macOS `orca` launcher starts the executable that `Info.plist` names.
4. `dlux/cli-link-notice` - upstream candidate: Settings > Command line says when Register replaces the `orca` link of another `.app`.
5. `dlux/remote-control` - upstream candidate: Claude Code chat mode: Remote Control in chat tabs, `orca agent launch --resume <session-id>` and `--remote-control` (#4). Stacked on `dlux/launch-refusal-cause`.
6. `dlux/session-mention` - upstream candidate: `@` lists other chats and terminals (#7).
7. `dlux/session-mention-hosts` - upstream candidate: `@` also lists the chats and terminals of the host's saved environments, and the note names `--environment` (#25). Stacked on `dlux/session-mention`.
8. `dlux/session-mention-links` - upstream candidate: a mention chip in a sent message opens the mentioned chat or terminal (fork PR #42). Stacked on `dlux/session-mention-hosts`.
9. `dlux/glue-mention-quote` - glue: the resolution of `dlux/session-mention` and `dlux/quote-chip`, which change the same lines (see "Glue branches"). It contains `dlux/session-mention-links`. Right before `dlux/quote-chip`.
10. `dlux/quote-chip` - upstream candidate: "Add to chat" quotes show as chips, with a comment after each chip on its line (#5, #27).
11. `dlux/quote-short-send` - upstream candidate: a long quote of a recent reply in the same chat goes to the agent shortened; the chat still shows it in full (#28). Stacked on `dlux/quote-chip`.
12. `dlux/quote-jump-history` - upstream candidate: a quote chip jump joins Back and Forward (#24). Stacked on `dlux/quote-chip`.
13. `dlux/item-chat-chips` - upstream candidate: in a bot item's Activity, the owner's comments show quotes and chat or terminal mentions as chat's chips; a quote chip shows its words in the Activity, a mention chip opens the session on the bot's host. The Other… field of a question card has chat's `@` list and chips, and an answer shows them. Mail about the owner's own comment or answer ends with chat's note for each bot it mentions (fork PR #58). Stacked on `dlux/glue-mention-quote`, the only branch with both the quote and the mention chips.
14. `dlux/glue-mention-chat-name` - glue: the resolution of `dlux/session-mention` and `dlux/mention-chat-name-search`, which change the `@` list's groups and the composer mention hook (see "Glue branches"). Right before `dlux/mention-chat-name-search`.
15. `dlux/mention-chat-name-search` - upstream candidate: an `@` query also lists the bots' chats whose name has a word that starts with it, as "Bot › Chat" rows after the bots (fork PR #65, upstream [#57800](https://github.com/stablyai/orca/pull/57800), issue [#57799](https://github.com/stablyai/orca/issues/57799)).
16. `dlux/chat-raw-view` - upstream candidate: a "Show raw" panel in a chat lists the exact messages sent to the agent and what comes back; a {} button under each reply opens it at that reply's entries, and a second click on it closes the panel (#32).
17. `dlux/peer-mail-sender-name` - upstream candidate: the "Message from" card of mail from a chat on another Orca names the sending chat and opens it on its Orca; no From-line change (fork PR #41, upstream [#57656](https://github.com/stablyai/orca/pull/57656), issue [#57593](https://github.com/stablyai/orca/issues/57593)).
18. `dlux/usage-panel-format` - upstream candidate: the status bar usage format has `{5h.time%}` (share of the window passed, or left in Remaining mode) and `{5h.total}` (window length) for each window (fork PR #55).
19. `dlux/bot-folder-unread` - upstream candidate: a bot folder in the sidebar shows its needs-you count only while it is folded, and the fold arrow keeps its place (no fork PR yet).
20. `dlux/local-webhooks` - upstream candidate: local webhooks without an Orca account; a host takes webhook calls on its own port, turned on in Settings > Automations > Local webhooks (fork PR #57).
21. `dlux/idle-agent-stop` - upstream candidate: a chat with no tab (a bot's background run, a worker) stops its idle agent after its own window, Settings > Chat > Behavior > "Stop idle background agents after" (default 15 minutes); Home Chats and busy or waiting chats keep theirs (fork PR #63).
22. `dlux/bot-move` - upstream candidate: move a bot to a paired computer. `orca bot move`, or Settings › Computer › Move, and the owner confirms on cards (Move in the bot's chat, the channel in the new bot's); the new bot is made on the target, the old one stays as `<name> (old)` for questions; the old bot packs an encrypted package that goes over the Orca connection, the new bot unpacks home, items, work, held mail, scheduled automations and the chats of Claude, Codex, Grok, Droid, pi, omp and Kimi; a stopped unpack rolls back and resumes (#60, fork PR #64). A Claude chat's own Orca records go with it, so it looks as before the move; `orca bot move pack-history` and `repair-history` (dry run, `--apply`, `--undo`) do the same for a bot moved earlier; a repair refuses a chat with a `/clear`, because `epoch-replace` leaves the sends' `accepted_sequence` as it was: drop that check if upstream moves it along. They need the optional `expectedSequence` on the journal's `epoch-replace` write (`journal-writer-command.ts`, `journal-sql-context-command.ts`): keep it when upstream changes that write. Its e2e: `bot-move.spec.ts` and `bot-move-history.spec.ts` in `tests/e2e/remote/paired-runtime/`.
23. `dlux/glue-move-export` - glue: the resolution of `dlux/bot-move` and the bot export branches, which share the Computer page, the CLI and RPC lists and the move's package code (see "Glue branches"). Right after `dlux/bot-move`; it holds the next three branches whole, so the release skips them.
24. `dlux/bot-export-import` - upstream candidate, not ours: `orca bot export` and `orca bot import` put a bot in a file and make it again on another Orca. Upstream PR [#73713](https://github.com/stablyai/orca/pull/73713) by gsxdsm, merged as it is, plus our fix for writes that follow a symlink out of the bot's home (fork PR #71). Drop it when #73713 merges; keep the fix commit if upstream still lacks it. It adds lines next to `dlux/bot-move`'s in `bot-handler-groups.ts`, `specs/bot.ts`, `bot-rpc-methods.ts` and perhaps `teammate-method-classes.json`: keep both sides, then run `pnpm generate:rpc-params-catalog`.
25. `dlux/bot-export-full` - upstream candidate: `orca bot export --full`: everything a bot has in one file, chats and closed items too; `--key-file` encrypts it, and also the plain bundle of #73713; also a plain import over 1 MiB, and a second import that keeps the owner's changes (fork PR #72). Stacked on `dlux/bot-export-import`. It holds files of `dlux/bot-move` (its phase 3) in `src/main/bots/moving/`, listed in the PR: after `dlux/bot-move` holds phase 3, keep its copies, except the few lines the PR lists under "Not the same" in `bot-move-package.ts`, `bot-move-package-read.ts`, `bot-move-automations.ts`, `bot-move-chat-journal.ts`, `bot-move-source-chats.ts` and `bot-move-codex-chats.ts`. Not offered before #73713 merges.
26. `dlux/bot-export-ui` - upstream candidate: the export and import windows, Bot settings > Computer > Export and New bot > From an exported file, with "Encrypt the file with a key" as a choice of its own (fork PR #73). Stacked on `dlux/bot-export-full`. Its e2e: `tests/e2e/workspaces/bots/bot-export-import.spec.ts`.
27. `dlux/orcad-ended-container-lock` - upstream candidate, not offered yet: a server container that was killed comes back on the same data. Upstream [#70991](https://github.com/stablyai/orca/pull/70991) refuses the lock of an ended container for good; the patch takes it over when nothing answers on the ended server's socket (fork PR #76). Known gap: see "Branch dlux/orcad-ended-container-lock".
28. `dlux/draft-indicator` - upstream candidate, not offered yet: a pencil in the sidebar on the lowest visible row that leads to an unsent draft; Settings > Appearance > Sidebar > "Mark unsent drafts", off by default (fork PR #79).
29. `dlux/glue-chips-no-fold` - glue: the resolution of `dlux/item-chat-chips` and `dlux/activity-no-fold`, which change the same lines of the Activity comment card (see "Glue branches"). Right before `dlux/activity-no-fold`.
30. `dlux/activity-no-fold` - fork-only (dlux preference), not offered: in a bot item's Activity nothing folds; an answered ask shows whole (its context, the question, the answer), and older plain comments no longer clamp to 3 lines (fork PR #70). It removes folding upstream chose.
31. `dlux/fork-release-channel` - fork-only: the release channel Stable; a fork version `<upstream version>+dlux.N` is a stable build and newer than its base (fork PR #38). The Nightly ended on 2026-11-30.
32. `dlux/fork-setup` - fork-only: identity, shared profile, update feed, headless orcad fallback, this file. Stacked on `dlux/cli-wrapper-exec`, `dlux/cli-link-notice` and `dlux/fork-release-channel` (it holds the resolution of their release repo lines, as a glue branch does). Last, except the branches stacked on it.
33. `dlux/profiles` - upstream candidate: app profiles, each a separate app with its own data, `~/.orca` and agent folders (fork PR #43). Stacked on `dlux/fork-setup`.
34. `dlux/profile-manager` - upstream candidate: the Profile Manager, `orca profiles` commands for user-set ids, kept data, rename, port and Start at login; saved ports (also the default app's `defaultPort`) that `orca serve` uses without `--port`; Settings > General "Port"; the runtime file names its owner (`role`) for the profile states (fork PR #46). Stacked on `dlux/profiles`.
35. `dlux/profile-manager-app` - upstream candidate: the Profile Manager is an app inside the Orca app (fork PR #47). Stacked on `dlux/profile-manager`.
36. `dlux/profile-manager-icons` - upstream candidate: icons in the Profile Manager (fork PR #48). Stacked on `dlux/profile-manager-app`. It merges `dlux/profile-icons` and `dlux/profile-icons-sticker` and holds the resolution of the branches, as a glue branch does. Right before `dlux/profile-icons`.
37. `dlux/profile-icons` - upstream candidate: profile icons and badges (fork PR #45). Stacked on `dlux/profiles`. It adds nothing after `dlux/profile-manager-icons`, and the release skips it.
38. `dlux/profile-icons-sticker` - upstream candidate: the `sticker` badge style; its golden test has its own limit (design section 8, "`sticker` has its own limit") (fork PR #50). Stacked on `dlux/profile-icons`. Right after `dlux/profile-icons`. It adds nothing after `dlux/profile-manager-icons`, and the release skips it.
39. `dlux/icon-selector` - upstream candidate: one icon chooser for Settings > Appearance > App icon and the Profile Manager: a base icon (the three built-in icons or an upload) and an optional badge; `set-icon default` for the default app's own icon (fork PR #59). Stacked on `dlux/profile-manager-icons`. Right after `dlux/profile-icons-sticker`.
40. `dlux/quit-stops-login-job` - upstream candidate: Quit Completely also unloads the profile's "Restart service at login" job, whose supervisor would start a new serve after the quit; Orca still starts at the next login and when opened (fork PR #68). Stacked on `dlux/profile-manager`.
41. `dlux/profile-updates` - upstream candidate: only the default app installs updates; a profile app checks and opens the default app, which asks to close the running profile apps (Quit Completely) and installs only when all are closed; after the update the window and those profile apps open again (fork PR #69). Stacked on `dlux/profile-manager`.

| Branch                            | Base                                                                                               | Kind               | Upstream PR                                                                                                                                                                                                                                             | Files                                                 | Check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dlux/launch-refusal-cause`       | `upstream-stable`                                                                                  | upstream candidate | [#57876](https://github.com/stablyai/orca/pull/57876); links upstream issue [#37143](https://github.com/stablyai/orca/issues/37143)                                                                                                                     | fork PR [#14](https://github.com/dluxhu/orca/pull/14) | `pnpm exec vitest run --config config/vitest.config.ts src/main/agent-launch/agent-launch-create-refusal.test.ts src/main/runtime/rpc/methods/agent-launch/agent-launch-create-refusal.test.ts src/main/runtime/rpc/methods/agent-launch/agent-launch-surfaces-refusal.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `dlux/claude-adopt-cwd`           | `upstream-stable`                                                                                  | upstream candidate | not offered: upstream fixed the main case in [#43325](https://github.com/stablyai/orca/pull/43325)                                                                                                                                                      | fork PR [#17](https://github.com/dluxhu/orca/pull/17) | `pnpm exec vitest run --config config/vitest.config.ts src/main/native-chat/agent-session-journal/history-import/adopted-transcript-source.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `dlux/cli-wrapper-exec`           | `upstream-stable`                                                                                  | upstream candidate | not offered: the same fix is in open upstream PR [#35382](https://github.com/stablyai/orca/pull/35382)                                                                                                                                                  | fork PR [#18](https://github.com/dluxhu/orca/pull/18) | `pnpm exec vitest run --config config/vitest.config.ts src/main/cli/packaged-assets/packaged-cli-assets.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `dlux/cli-link-notice`            | `upstream-stable`                                                                                  | upstream candidate | issue [#43460](https://github.com/stablyai/orca/issues/43460); PRs [#43876](https://github.com/stablyai/orca/pull/43876) (async realpath for upstream lint) and [#49249](https://github.com/stablyai/orca/pull/49249)                                   | fork PR [#19](https://github.com/dluxhu/orca/pull/19) | `pnpm exec vitest run --config config/vitest.config.ts src/main/cli/installation/cli-installer-other-app-notice.test.ts src/renderer/src/components/settings/cli/install/use-cli-registration-actions.test.ts src/renderer/src/lib/cli/cli-user-facing-detail.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `dlux/remote-control`             | `dlux/launch-refusal-cause`                                                                        | upstream candidate | Remote Control: drop when stablyai/orca#43490 (or #40020) merges; we support #43490. `--resume`: [#57945](https://github.com/stablyai/orca/pull/57945), stacked on #57876; links upstream issue [#37143](https://github.com/stablyai/orca/issues/37143) | fork PR [#3](https://github.com/dluxhu/orca/pull/3)   | `pnpm exec vitest run --config config/vitest.config.ts src/main/claude/structured/claude-structured-remote-control.test.ts src/main/native-chat/agent-session-wire/providers/structured-agent-session-adapter-router-remote-control.test.ts src/main/agent-launch/agent-launch-resume.test.ts src/main/runtime/rpc/methods/agent-launch/agent-launch-surfaces-resume.test.ts src/main/runtime/rpc/methods/agent-launch/agent-launch-resume-unknown-cause.test.ts src/main/runtime/rpc/methods/agent-launch/agent-launch-surfaces-remote-control.test.ts src/shared/rpc-contract/agent-launch/agent-launch-params.test.ts src/cli/agents/agent-launch-request.test.ts src/cli/index-agent-launch.test.ts` |
| `dlux/session-mention`            | `upstream-stable`                                                                                  | upstream candidate | issue [#43462](https://github.com/stablyai/orca/issues/43462); PRs [#47667](https://github.com/stablyai/orca/pull/47667) and [#49519](https://github.com/stablyai/orca/pull/49519)                                                                      | fork PR [#10](https://github.com/dluxhu/orca/pull/10) | `pnpm exec vitest run --config config/vitest.config.ts src/renderer/src/components/native-chat/composer src/shared/orchestration/mailbox`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `dlux/session-mention-hosts`      | `dlux/session-mention`                                                                             | upstream candidate | —                                                                                                                                                                                                                                                       | fork PR [#29](https://github.com/dluxhu/orca/pull/29) | `pnpm exec vitest run --config config/vitest.config.ts src/main/runtime/rpc/methods/native-chat/native-chat-mention-sessions.test.ts src/renderer/src/components/native-chat/composer src/shared/orchestration/mailbox`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `dlux/session-mention-links`      | `dlux/session-mention-hosts`                                                                       | upstream candidate | [#53588](https://github.com/stablyai/orca/pull/53588)                                                                                                                                                                                                   | fork PR [#42](https://github.com/dluxhu/orca/pull/42) | `pnpm exec vitest run --config config/vitest.config.ts src/renderer/src/components/native-chat/messages/rows/NativeChatUserMessageRow.mentions.test.tsx src/shared/orchestration/mailbox`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `dlux/glue-mention-quote`         | `dlux/session-mention-links` + `dlux/quote-chip`                                                   | glue               | none                                                                                                                                                                                                                                                    | see "Glue branches"                                   | the checks of both branches                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `dlux/quote-chip`                 | `upstream-stable`                                                                                  | upstream candidate | issue [#43461](https://github.com/stablyai/orca/issues/43461); PRs [#46362](https://github.com/stablyai/orca/pull/46362) and [#47949](https://github.com/stablyai/orca/pull/47949) closed; upstream has part of it now                                  | fork PR [#12](https://github.com/dluxhu/orca/pull/12) | `pnpm exec vitest run --config config/vitest.config.ts src/renderer/src/components/native-chat/composer/editor src/renderer/src/components/native-chat/selection-quotes`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `dlux/quote-short-send`           | `dlux/quote-chip`                                                                                  | upstream candidate | —                                                                                                                                                                                                                                                       | fork PR [#31](https://github.com/dluxhu/orca/pull/31) | `pnpm exec vitest run --config config/vitest.config.ts src/renderer/src/components/native-chat/composer/submit src/renderer/src/components/native-chat/selection-quotes`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `dlux/quote-jump-history`         | `dlux/quote-chip`                                                                                  | upstream candidate | [#57927](https://github.com/stablyai/orca/pull/57927) (a sent quote goes back to its source)                                                                                                                                                            | fork PR [#26](https://github.com/dluxhu/orca/pull/26) | `pnpm exec vitest run --config config/vitest.config.ts src/renderer/src/components/native-chat/selection-quotes`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `dlux/item-chat-chips`            | `dlux/glue-mention-quote`                                                                          | upstream candidate | not submitted                                                                                                                                                                                                                                           | fork PR [#58](https://github.com/dluxhu/orca/pull/58) | `pnpm exec vitest run --config config/vitest.config.ts src/renderer/src/components/bots/items/BotItemCommentChips.test.tsx src/renderer/src/components/bots/items/use-bot-item-question-steps.test.tsx src/shared/bots/bot-item-held-answers.test.ts src/main/runtime/rpc/methods/bots-items-self-echo-mail.test.ts`                                                                                                                                                                                                                                                                                                                                                                                     |
| `dlux/glue-mention-chat-name`     | `dlux/session-mention` + `dlux/mention-chat-name-search`                                           | glue               | none                                                                                                                                                                                                                                                    | see "Glue branches"                                   | the checks of both branches                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `dlux/mention-chat-name-search`   | `upstream-stable`                                                                                  | upstream candidate | [#57800](https://github.com/stablyai/orca/pull/57800) (issue [#57799](https://github.com/stablyai/orca/issues/57799))                                                                                                                                   | fork PR [#65](https://github.com/dluxhu/orca/pull/65) | `pnpm exec vitest run --config config/vitest.config.ts src/renderer/src/components/native-chat/composer/pickers/native-chat-mention-chat-search.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `dlux/chat-raw-view`              | `upstream-stable`                                                                                  | upstream candidate | [#57686](https://github.com/stablyai/orca/pull/57686)                                                                                                                                                                                                   | fork PR [#33](https://github.com/dluxhu/orca/pull/33) | `pnpm exec vitest run --config config/vitest.config.ts src/renderer/src/components/native-chat/messages/diagnostics/NativeChatRawPanel.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `dlux/peer-mail-sender-name`      | `upstream-stable`                                                                                  | upstream candidate | [#57656](https://github.com/stablyai/orca/pull/57656) (issue [#57593](https://github.com/stablyai/orca/issues/57593))                                                                                                                                   | fork PR [#41](https://github.com/dluxhu/orca/pull/41) | `pnpm exec vitest run --config config/vitest.config.ts src/main/runtime/rpc/methods/orchestration/federation/peer-mail.test.ts src/main/runtime/orchestration/mailbox/formatting/message-formatting.test.ts src/renderer/src/components/native-chat/NativeChatAgentMessageCard.peer-sender.test.tsx src/main/runtime/orchestration/federation/peer-mail/peer-mail-sender-snapshot.test.ts`                                                                                                                                                                                                                                                                                                               |
| `dlux/usage-panel-format`         | `upstream-stable`                                                                                  | upstream candidate | [#52937](https://github.com/stablyai/orca/pull/52937)                                                                                                                                                                                                   | fork PR [#55](https://github.com/dluxhu/orca/pull/55) | `pnpm exec vitest run --config config/vitest.config.ts src/renderer/src/components/status-bar/usage/usage-format-template.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `dlux/bot-folder-unread`          | `upstream-stable`                                                                                  | upstream candidate | [#85839](https://github.com/stablyai/orca/pull/85839), closed                                                                                                                                                                                           | no fork PR yet                                        | `pnpm fixtures:shot bots/BotFolder`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `dlux/local-webhooks`             | `upstream-stable`                                                                                  | upstream candidate | in three parts: [#60947](https://github.com/stablyai/orca/pull/60947), [#60949](https://github.com/stablyai/orca/pull/60949), [#60961](https://github.com/stablyai/orca/pull/60961)                                                                     | fork PR [#57](https://github.com/dluxhu/orca/pull/57) | `pnpm exec vitest run --config config/vitest.config.ts src/main/webhooks/local`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `dlux/idle-agent-stop`            | `upstream-stable`                                                                                  | upstream candidate | [#57693](https://github.com/stablyai/orca/pull/57693)                                                                                                                                                                                                   | fork PR [#63](https://github.com/dluxhu/orca/pull/63) | `pnpm exec vitest run --config config/vitest.config.ts src/main/native-chat/agent-session-wire/termination/structured-agent-session-background-idle-stop.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `dlux/bot-move`                   | `upstream-stable`                                                                                  | upstream candidate | in parts: [#57926](https://github.com/stablyai/orca/pull/57926), [#57952](https://github.com/stablyai/orca/pull/57952), [#57977](https://github.com/stablyai/orca/pull/57977), [#57986](https://github.com/stablyai/orca/pull/57986)                    | fork PR [#64](https://github.com/dluxhu/orca/pull/64) | `pnpm exec vitest run --config config/vitest.config.ts src/main/bots/moving/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `dlux/glue-move-export`           | `dlux/bot-move` + `dlux/bot-export-ui`                                                             | glue               | none                                                                                                                                                                                                                                                    | see "Glue branches"                                   | the checks of both branches                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `dlux/bot-export-import`          | `upstream-stable`                                                                                  | upstream candidate | [#73713](https://github.com/stablyai/orca/pull/73713) by gsxdsm; links upstream issue [#73709](https://github.com/stablyai/orca/issues/73709). Drop ours when it merges                                                                                 | fork PR [#71](https://github.com/dluxhu/orca/pull/71) | `pnpm exec vitest run --config config/vitest.config.ts src/main/bots/bot-migration src/cli/bots/bot-migration.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `dlux/bot-export-full`            | `dlux/bot-export-import`                                                                           | upstream candidate | not submitted; after #73713 merges                                                                                                                                                                                                                      | fork PR [#72](https://github.com/dluxhu/orca/pull/72) | `pnpm exec vitest run --config config/vitest.config.ts src/main/bots/bot-migration src/main/bots/moving/ src/cli/bots/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `dlux/bot-export-ui`              | `dlux/bot-export-full`                                                                             | upstream candidate | not submitted; after #73713 merges                                                                                                                                                                                                                      | fork PR [#73](https://github.com/dluxhu/orca/pull/73) | `pnpm fixtures:shot bots/bot-files/bot-files`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `dlux/orcad-ended-container-lock` | `upstream-stable`                                                                                  | upstream candidate | not offered yet                                                                                                                                                                                                                                         | fork PR [#76](https://github.com/dluxhu/orca/pull/76) | `pnpm exec vitest run --config config/vitest.config.ts src/main/orcad` (its lock tests run on Linux only), and `config/docker/orca-server/smoke.sh`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `dlux/draft-indicator`            | `upstream-stable`                                                                                  | upstream candidate | not offered yet                                                                                                                                                                                                                                         | fork PR [#79](https://github.com/dluxhu/orca/pull/79) | `pnpm exec vitest run --config config/vitest.config.ts src/renderer/src/components/sidebar/drafts` and `pnpm fixtures:shot sidebar/drafts/SidebarDrafts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `dlux/glue-chips-no-fold`         | `dlux/item-chat-chips` + `dlux/activity-no-fold`                                                   | glue               | none                                                                                                                                                                                                                                                    | see "Glue branches"                                   | the checks of both branches                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `dlux/activity-no-fold`           | `upstream-stable`                                                                                  | fork-only          | not offered: fork-only (dlux preference), removes folding upstream chose                                                                                                                                                                                | fork PR [#70](https://github.com/dluxhu/orca/pull/70) | `pnpm exec vitest run --config config/vitest.config.ts src/renderer/src/components/bots/items/BotItemCommentCard.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `dlux/fork-release-channel`       | `upstream-stable`                                                                                  | fork-only          | none                                                                                                                                                                                                                                                    | fork PR [#38](https://github.com/dluxhu/orca/pull/38) | `pnpm exec vitest run --config config/vitest.config.ts src/shared/updater/release-channel-fork.test.ts src/shared/updater/release-channel.test.ts src/main/updater/releases/updater-latest-stable-release-fork.test.ts src/main/updater/releases/updater-release-builds-fork.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `dlux/fork-setup`                 | `upstream-stable` (+ `dlux/cli-wrapper-exec`, `dlux/cli-link-notice`, `dlux/fork-release-channel`) | fork-only          | none                                                                                                                                                                                                                                                    | see "Branch dlux/fork-setup: Files"                   | see "Branch dlux/fork-setup: Check"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `dlux/profiles`                   | `dlux/fork-setup`                                                                                  | upstream candidate | [#49017](https://github.com/stablyai/orca/pull/49017) and [#49018](https://github.com/stablyai/orca/pull/49018)                                                                                                                                         | fork PR [#43](https://github.com/dluxhu/orca/pull/43) | see "Branch dlux/profiles"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `dlux/profile-manager`            | `dlux/profiles`                                                                                    | upstream candidate | planned, stacked on the profiles PRs                                                                                                                                                                                                                    | fork PR [#46](https://github.com/dluxhu/orca/pull/46) | `pnpm exec vitest run --config config/vitest.config.ts src/cli/app-profiles src/main/app-profiles src/shared/app-profiles src/main/menu/register-app-menu-profiles.test.ts src/renderer/src/components/profile-manager src/renderer/src/components/settings/general/StartAtLoginSetting.test.tsx src/cli/server/serve-service.test.ts src/cli/runtime/commands/cli-lifecycle-handlers.test.ts src/main/runtime/rpc/server/runtime-rpc-metadata-role.test.ts src/main/orcad/host-runtime/orcad-runtime-rpc.test.ts`                                                                                                                                                                                       |
| `dlux/profile-manager-app`        | `dlux/profile-manager`                                                                             | upstream candidate | planned, stacked on the profiles PRs                                                                                                                                                                                                                    | fork PR [#47](https://github.com/dluxhu/orca/pull/47) | `pnpm exec vitest run --config config/vitest.config.ts config/scripts/desktop-distribution/macos/macos-profile-manager-app.test.mjs src/cli/app-profiles src/main/app-profiles src/main/updater/mac-install/macos-update-running-instances.test.ts src/renderer/src/components/profile-manager src/cli/runtime/commands/cli-lifecycle-handlers.test.ts src/main/runtime/rpc/server/runtime-rpc-metadata-role.test.ts src/main/orcad/host-runtime/orcad-runtime-rpc.test.ts src/shared/app-profiles src/renderer/src/components/settings/general`                                                                                                                                                         |
| `dlux/profile-manager-icons`      | `dlux/profile-manager-app` + `dlux/profile-icons-sticker`                                          | upstream candidate | planned, stacked on the profiles PRs                                                                                                                                                                                                                    | fork PR [#48](https://github.com/dluxhu/orca/pull/48) | `pnpm exec vitest run --config config/vitest.config.ts src/cli/app-profiles src/main/app-profiles src/shared/icon-badger src/renderer/src/components/profile-manager src/cli/runtime/commands/cli-lifecycle-handlers.test.ts src/main/runtime/rpc/server/runtime-rpc-metadata-role.test.ts src/main/orcad/host-runtime/orcad-runtime-rpc.test.ts src/shared/app-profiles src/renderer/src/components/settings/general`                                                                                                                                                                                                                                                                                   |
| `dlux/profile-icons`              | `dlux/profiles`                                                                                    | upstream candidate | [#57969](https://github.com/stablyai/orca/pull/57969) (the badge drawing); the rest is planned, stacked on the profiles PRs                                                                                                                             | fork PR [#45](https://github.com/dluxhu/orca/pull/45) | `pnpm exec vitest run --config config/vitest.config.ts src/cli/app-profiles src/shared/icon-badger src/main/app-profiles/app-profile-dock-icon.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `dlux/profile-icons-sticker`      | `dlux/profile-icons`                                                                               | upstream candidate | planned, stacked on the profiles PRs                                                                                                                                                                                                                    | fork PR [#50](https://github.com/dluxhu/orca/pull/50) | `pnpm exec vitest run --config config/vitest.config.ts src/shared/icon-badger`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `dlux/icon-selector`              | `dlux/profile-manager-icons`                                                                       | upstream candidate | planned, stacked on the profiles PRs                                                                                                                                                                                                                    | fork PR [#59](https://github.com/dluxhu/orca/pull/59) | `pnpm exec vitest run --config config/vitest.config.ts src/cli/app-profiles src/main/app-profiles src/renderer/src/components/profile-manager src/renderer/src/components/settings/appearance src/shared/app-profiles src/main/window/desktop-integration/app-icon.fork.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `dlux/quit-stops-login-job`       | `dlux/profile-manager`                                                                             | upstream candidate | planned, stacked on the profiles PRs                                                                                                                                                                                                                    | fork PR [#68](https://github.com/dluxhu/orca/pull/68) | `pnpm exec vitest run --config config/vitest.config.ts src/main/app-profiles/app-profile-dock.test.ts src/main/app-profiles/app-profile-startup.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `dlux/profile-updates`            | `dlux/profile-manager`                                                                             | upstream candidate | planned, stacked on the profiles PRs                                                                                                                                                                                                                    | fork PR [#69](https://github.com/dluxhu/orca/pull/69) | `pnpm exec vitest run --config config/vitest.config.ts src/main/app-profiles/app-profile-update.test.ts src/main/app-profiles/app-profile-serve-restart.test.ts src/main/updater/mac-install/updater-mac-install.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

Dropped from the release order (the branches and their fork PRs stay, closed):

- `dlux/chat-compaction-marker` (fork PR [#40](https://github.com/dluxhu/orca/pull/40)): upstream
  [#57940](https://github.com/stablyai/orca/pull/57940), in v1.4.292, shows the compaction divider in
  chats imported from Claude transcripts. Dropped at 1.4.292-dlux.1.
- `dlux/client-bot-mention-pill` (fork PR [#54](https://github.com/dluxhu/orca/pull/54)): replaced by
  upstream [#57091](https://github.com/stablyai/orca/pull/57091), in v1.4.292. Dropped at 1.4.292-dlux.1.

- `dlux/chat-send-key` (fork PR [#23](https://github.com/dluxhu/orca/pull/23)): upstream
  [#78879](https://github.com/stablyai/orca/pull/78879), in v1.4.323, has the same option. Dropped at
  1.4.323-dlux.1.
- `dlux/chat-bare-refs-plain` (fork PR [#39](https://github.com/dluxhu/orca/pull/39)): upstream
  [#81002](https://github.com/stablyai/orca/pull/81002), in v1.4.323, has Settings > Chat UI > Behavior,
  "Link #123 to GitHub in chat", one switch for all projects. Dropped at 1.4.323-dlux.1.

To add a branch: base it on `upstream-stable`, add it to the numbered list above (upstream candidates
before fork-only ones), add a row, and add a "Branch" section below. Add one line for it to the
"Patches" list in `.github/README.md`. When its upstream state changes, update its "Upstream PR" cell.

## Steps for a new upstream stable tag

Do these steps when upstream publishes a new stable tag. Do not wait for a newer tag.

Before the first merge:

- Turn off git's background repack in the main clone: `git config maintenance.auto false;
  git config gc.auto 0`. Unset both after the release. Many merges in a row start a repack, which
  slows every git command and can fail on the packs that another worktree uses.
- The public-text guard skips a line of a public commit only when a branch of a public GitHub remote
  contains it. So push the tag's commit first (step 2, or `git push origin <tag>^{commit}:refs/heads/base/<tag>`)
  and fetch.
- A check worktree can share `node_modules` by a symlink. Then set
  `npm_config_verify_deps_before_run=false pnpm_config_verify_deps_before_run=false`: else each `pnpm <script>`,
  also the ones that Playwright starts, runs a hidden install that points the `@orca/*` links of the
  shared folder at the check worktree.

1. Fast-forward `main` to upstream (for upstream submissions):
   `git fetch upstream --tags && git checkout main && git merge --ff-only upstream/main && git push origin main`.
2. Move `upstream-stable` to the newest stable tag:
   `git branch -f upstream-stable <tag> && git push --force-with-lease origin upstream-stable`.
3. Merge the new tag into every branch. The scripts are in `config/scripts/fork/release-tools/`; run
   them from any worktree of the fork, with each branch checked out in a worktree of its own:

   ```sh
   R=config/scripts/fork/release-tools
   $R/heads.sh <old tag>                        # every branch: local == origin, has the old tag
   $R/own-diff.sh save <old tag> <dir>/before   # each branch's own diff, before the merges
   $R/merge-all.sh <new tag> <old tag> --plan   # the merges, in order; changes nothing
   $R/merge-all.sh <new tag> <old tag>          # stops at a conflict: fix, commit, --from <branch>
   $R/own-diff.sh save <new tag> <dir>/after    # after pushing; reads origin/dlux/*
   $R/own-diff.sh compare <dir>/before <dir>/after
   $R/lost-lines.mjs --merged <old tag> <new tag> origin/dlux/<branch>...   # in release order
   ```

   A branch on `upstream-stable` merges the new tag with the old tag as merge base. Each stable
   tag is on its own upstream release branch, and git's own base would re-apply the old tag's
   stable-only commits. So a file that only those commits changed takes the version of the new
   tag. A stacked branch merges its updated base branches (the "Base" cell of its row). Resolve
   the conflicts with the branch's "Re-apply" notes, run its check, and push it (a plain push).
   `compare` prints SAME for a branch whose own change did not move; look at every DIFF.

   A merge can drop one of our fixes without a conflict and without a red test. So read each line
   of `lost-lines.mjs` before the build: a line of ours that is gone is in upstream now, dropped on
   purpose, or lost. Put a lost line back, with a test when none caught it. Leave
   `dlux/bot-export-import` out: it is based on upstream `main`, not on the tag.

   An upstream PR branch gets upstream `main` merged in, not the tag. Upstream's CI tests the merge
   with `main` and checks the format of every changed file, `mobile/` included. After the merge, run
   `lost-lines.mjs upstream/main <old head>..<new head>` for it. A review fix that only the PR
   branch has goes into the patch branch too.

4. Build one release on that tag (below). Publish it only on the owner's go-ahead.

## Release steps

The scripts are in `config/scripts/fork/release-tools/` (with `config/scripts/fork/build-release.sh`).
Each one prints its usage when it is called without arguments. The heavy ones (`checks.sh`,
`build-app.sh`) take minutes and a lot of memory: run each as one job. `NODE_BIN_DIR=<Node 24
bin folder>` puts that Node first in `PATH`.

1. Start from a clean tree, with the stable tag merged into every branch, and every branch
   pushed. `heads.sh <tag>` shows each branch's origin and local head, whether it has the tag,
   and its worktree. Turn off git's background repack in the main clone while the release runs
   (`git config maintenance.auto false; git config gc.auto 0`; unset both after): a repack
   during `build-release.sh` gave "packfile index unavailable" errors.
2. The combined check tree: `combine.sh <tag> <check worktree>` detaches that worktree at the
   tag and merges every branch of "Release order" into it. Then
   `checks.sh <check worktree> <tag> <log dir>`: install, the targeted tests (the fork diff's
   test files and the "Check" column paths), the `.mjs` tests, oxlint and oxfmt of the fork
   diff, the node, web and cli typecheck, the two localization checks,
   `test:repro:skills-cli-runtime`, the fork's `*.test.sh`, and three upstream CI gates: `gate`
   (code quality of the changed files), `ratchets` and `wire` (the wire snapshot; it needs the
   tag fetched). It prints `result: PASS`.
   To check only some steps again after a fix: `checks.sh <wt> <tag> <dir> vitest tc`, and
   `TESTS="<paths>"` for the failed test files. Fix on the owning branch, merge forward to the
   branches stacked on it (and the glue branches), push, and combine again.
   - Two branches that merged the tag can conflict in a file that neither changed, because each
     merge took the tag's version from another base. `combine.sh` keeps the combined version of a
     file that the branch has as the tag has it.
     It stops when one side deletes a file that the other changed: `git rm` or `git add` the file,
     commit, and run it again with `RESUME=1`.
   - The fork CI runs the whole check set on Linux and Windows: push the combined tree as
     `ci/combined-<version>` and open a fork PR to `upstream-stable`, not a draft. It never merges;
     close it and delete the branch after the release. A new push cancels the run.
   - For a Playwright spec without a local build, download the run's `e2e-build-out` artifact into the
     check worktree's `out/` and set `SKIP_BUILD=1 ORCA_BACKGROUND_LAUNCH=1`.
   - Run the checks on the combined tree, not only per branch: a new tag can remove an
     upstream API that a patch uses, and two patches can meet in one test (each branch passes
     alone).
   - A runtime string with `{{...}}` must also be in `src/renderer/src/i18n/en-runtime-required.json`,
     or `verify:localization-runtime-catalog` fails.
3. Run `config/scripts/fork/build-release.sh --remote origin`. Options: `--base <tag>` picks
   a stable tag, `--version <version>` sets the version, `--upstream <name>` names the
   upstream remote.
   - The base is the newest upstream stable tag (`vX.Y.Z`). The script refuses a base that is
     not a stable tag.
   - The version is `<base version>+dlux.<N>`, for example `1.4.329+dlux.1`. N goes up by
     one when the same base is built again. The last commit puts it into `package.json`
     (`stamp-version.sh`): the Linux server reports that version.
   - It makes `release/<version>` from the base in a new worktree and adds each branch of
     "Release order" as one commit: the branch's diff from the stable commit it is based on,
     by a 3-way cherry-pick. A stacked branch adds only its own change: its diff from the part
     of each earlier branch of the order that it contains (all merge bases with each earlier
     tip, merged with merge-tree). Then it tags `v<version>` and moves the local
     `release/latest` branch to the tag. It prints the push commands. It never pushes.
   - It refuses a dirty tree and an identity that is not a GitHub noreply address.
   - It warns when a branch does not contain the base tag: merge the tag into the branch.
   - A pinned release (a branch released at an older commit than its head): put each branch at its
     pin under a local ref namespace, `git update-ref refs/remotes/<name>/dlux/<branch> <commit>`
     for every branch of the order and `dlux/fork-setup`, and run with `--remote <name>`. The
     combined check tree must merge the same commits.
     1.4.323-dlux.4 has `dlux/item-chat-chips` at `b9be882f23b` and `dlux/glue-chips-no-fold` at
     `088fbb0fa17`: no item mentions (the `@` list in Other…, the note for each mentioned bot).
   - A pick that rerere resolves to the tree as it is adds nothing, and the script skips it.
   - On a conflict it stops with the branch, the files and the clean-up commands. Merge the
     tag into the branch and resolve there, or fix the files in the release worktree and run
     `git rerere` to record the fix. Clean up, and run the script again: rerere replays the fix.
   - The release tree must be the checked tree (make that one with `VERSION=<version> combine.sh`): `git diff --quiet <combined HEAD> release/<version>`.
     `build-release.sh` reads `origin/` refs and `combine.sh` local ones (`REMOTE=origin` for the same refs), so push first.
     A fix after the checks means: remove the local tag, branch and worktree, move the local
     `release/latest` back, and run it again.
4. Build, notarize and check the app in the release worktree, on an Apple Silicon Mac with Node 24,
   pnpm, the fork's Developer ID Application certificate in the login keychain (team
   `FORK_IDENTITY.macTeamId`) and a notarytool keychain profile named `notarytool` (another name:
   `NOTARY_PROFILE=<name>`; check it with `xcrun notarytool history --keychain-profile notarytool`)
   and the Rust toolchain that `native/rust-toolchain.toml` pins (the script stops without it; it
   does not install it). Before the build, compare upstream's `config/electron-builder.config.cjs`
   and `.github/workflows/release-mac-build.yml` with the last base: a new packaging step or
   `Info.plist` key can also change the Profile Manager and the profile apps:

   ```sh
   gh release download v<base> -R stablyai/orca -p 'Orca-<base>-arm64-mac.zip' -D <dir>
   LAST_RELEASE_ZIP=<last fork release zip> LAST_RELEASE_COMMIT=<its commit> \
     config/scripts/fork/release-tools/build-app.sh <release worktree> <version> <dir>/Orca-<base>-arm64-mac.zip
   ```

   It prints `result: PASS` after these steps:
   - The Swift helpers. A helper whose sources are the same as in the last fork release is
     taken from that app (upstream's helpers have no fork identity); else it is built. The
     Computer Use, socket-owner and Menu Bar helpers are always built.
   - Upstream's bundled Bun runtime (`ORCA_BUNDLED_BUN_AOT_RUNTIME`) is left out: the app runs on
     its Node runtime without it, as in all earlier fork releases.
   - `pnpm install` (also in `mobile/`: `build:desktop` builds the phone page),
     `build:desktop`, `ensure:electron-runtime`, the orcad template: common files and
     darwin-arm64 from this worktree, the other targets' native slots grafted from upstream's
     app of the same version (`graft-orcad-template-targets.mjs`), then
     `ORCA_MAC_RELEASE=1 APPLE_KEYCHAIN_PROFILE=notarytool ORCA_REQUIRE_ORCAD_TEMPLATE=1 electron-builder --mac zip dmg --arm64 -c.extraMetadata.version=<version>`.
   - Signing and notarization. `ORCA_MAC_RELEASE=1` is upstream's release signing: the app, the
     nested Profile Manager app and every helper (Computer Use, Menu Bar, terminal host, the
     `Contents/MacOS` helpers, the orcad template binaries) get the Developer ID, the hardened
     runtime, a secure timestamp and upstream's entitlements
     (`resources/build/entitlements.mac.plist`, `entitlements.computer-use.mac.plist` for the
     Computer Use helper). electron-builder then sends the app to Apple
     (`notarytool submit --wait` with the keychain profile) and staples it, before it makes the
     zip and the dmg. The terminal host check expects the fork's team (`ORCA_MAC_TEAM_ID` in
     `config/electron-builder.config.cjs` reads `FORK_IDENTITY.macTeamId`). The script then signs
     the dmg, sends it to Apple, staples it, and writes the dmg's blockmap and its sha512 and
     size in `latest-mac.yml` again (`restamp-dmg.mjs`): stapling changes the file. It prints both
     notarization ids, and Apple's log summary of the dmg. To read a log:
     `xcrun notarytool log <id> --keychain-profile notarytool`.
   - The checks: version, orcad template, the nested Profile Manager app (bundle id, name,
     role, no `orca:` claim, a real framework folder, links that stay in the outer app),
     `codesign --verify --deep --strict` of the app and `--verify` of the nested app, and
     `notarized.sh <worktree>/dist`: every signature (Developer ID of the fork's team, hardened
     runtime, timestamp), `spctl -a -vv -t exec` of the app and
     `spctl -a -vv -t open --context context:primary-signature` of the dmg (both
     `source=Notarized Developer ID`), `xcrun stapler validate` of the app, the dmg and the app
     in the zip (the same CDHash as the notarized app), and the sha512 and size of the zip and the
     dmg in `latest-mac.yml`.
   - The smoke tests, each with a clean environment, a temp home and a free port: `orca --help`,
     the CLI in the Manager app finds the outer app, `orca serve` is ready, local webhooks
     (`settings.update` over the runtime socket, then a POST without a key gives 401 and one to
     an unknown hook 404), and the Profile Manager page renders in a hidden window
     (`SKIP_PM_SMOKE=1` skips it).
   - Notes:
     - Upstream CI builds the native slots of each target on its own runner and merges them
       (`.github/workflows/node-server-tests.yml`, job `desktop_template`). One Mac cannot build
       them. The fork changes no native code, so it uses upstream's slots of the same version.
       The graft script copies only `targets/`, checks each file against upstream's manifest, and
       runs the template check for every target.
     - The nested Profile Manager app (from the `afterPack` hook) gets `--verify` without
       `--strict`: its links point out of the nested bundle. Notarization accepts them. It
       signs the loose dylibs of its framework copy one by one (`codesign --deep` skips them).
     - `latest-mac.yml` names the zip as GitHub serves it (`orca-<version>-arm64-mac.zip`); on
       disk it is `Orca @dLux-<version>-arm64-mac.zip`. `publish.sh` uploads it under the yml's name.
     - The `ORCA_E2E_*` variables give serve a mock Keychain. Without them, a build with a new
       code signature waits for the "orca Safe Storage" Keychain prompt.
     - `--mac zip dmg` is necessary: the config lists x64 and arm64 for each target, so
       `--arm64` alone also starts an x64 package, and that fails on an arm64-only install.
     - A notarization that failed from a timeout or a network error needs no new build of the
       sources, but run `build-app.sh` again: it signs and notarizes as one step.
     - The build stops before a step when the disk has less than 10 GiB free.
     - electron-builder packs any stray file in the worktree's root folder into `app.asar`. Keep logs
       out of it: the root of `app.asar` holds only `.coderabbit.yaml`, `LICENSE`, `out`,
       `package.json` and `resources`.

5. For a release that changes the profile apps (a new Electron, the loader, the profile
   create code): `NEW_APP=<release worktree>/dist/mac-arm64/<app> config/scripts/fork/release-tools/profile-e2e.sh dry`,
   then `run` when nobody uses the Mac (about 15 min, it starts the app). A profile made by the
   installed release gets the new build as its default app: the refresh must run, the app
   starts again by itself, and the menu bar shows the profile name. The script puts back what
   LaunchServices, launchd, the Keychain and the preferences got, and prints what changed in
   the real home folder (must be empty).
6. The Linux server files come before the release, never after it. Servers install the newest
   release, so a release without them, or with files that fail the smoke test, breaks them.
   Push only the release branch: `git push origin release/<version>`. That starts
   `fork-server-release.yml`, which builds both tarballs and runs `smoke.sh` on that commit. Wait
   until the run is green. If it is red, nothing is public yet: fix it on the owning branch and cut
   the release again. Step 4 can run at the same time.
7. On the owner's go-ahead: `git push origin v<version>`,
   `git push --force-with-lease=release/latest:<old sha> origin <new sha>:refs/heads/release/latest`
   (and `upstream-stable` the same way after a base move). Then
   `config/scripts/fork/release-tools/publish.sh <release worktree> <version> <notes file>` makes
   the GitHub release on `dluxhu/orca` from the tag, with the zip, the dmg, both blockmaps,
   `latest-mac.yml` and the Linux files of step 6. It refuses a build that `notarized.sh` does not
   pass (not notarized, not stapled, or `latest-mac.yml` out of date) and a commit without a green
   run of step 6, and checks that `/releases/latest/download/latest-mac.yml` serves the build's
   file. The workflow then runs again on the published release and pushes the Docker image. The
   notes: what is new, the patch list (one line per fork PR), the known issues.

   **Before the release becomes the newest one, do one real in-app update.** No other check runs
   that path: up to 1.4.323-dlux.4, an update left Orca without a window.
   - Start: a Mac with the previous release, the default app with its window open, one profile app
     with a window, and one that runs only in the background. Install the new version from inside
     the app.
   - Then, without a click: the default app's window is back, the profile app with a window has one
     again, the background one runs without one, and each shows the new version. An update from
     1.4.323-dlux.4 or older opens only the default app's window; the notes name this known issue
     (the profile apps need one click).
   - To offer the build only to that Mac, publish it as a GitHub prerelease: the build picker
     (Option-click the "About" header in Settings > General) lists prereleases, and the normal
     check asks only for the newest release. Two limits, both from reading the code: `publish.sh`
     has no option for it, and `fork-server-release.yml` runs on any published release, so a
     prerelease already moves the Docker tag `latest`.

## Glue branches

Two patch branches that are not stacked can change the same lines. The release then stops when
it applies the later one. A glue branch holds the resolution, so the release does not depend on
a local rerere cache:

- Make it from the first branch, merge the second branch into it, and commit the resolution.
- Put it in the release order right before the second branch. The release applies the second
  branch's change and the resolution together. The second branch then adds nothing and is
  skipped, and branches stacked on it apply only their own change.
- When either branch changes, merge both into the glue branch again.

`dlux/glue-mention-quote` is the glue of `dlux/session-mention` and `dlux/quote-chip`. Both
change the chat markdown extension (agent mentions, quote chips) and the user message row.
The glue contains the whole mention stack (`dlux/session-mention-hosts`, `dlux/session-mention-links`),
because those branches change the user message row test too. When one of them changes, merge
`dlux/session-mention-links` into the glue branch.

`dlux/glue-mention-chat-name` is the glue of `dlux/session-mention` and
`dlux/mention-chat-name-search`. Both change the `@` list's groups and headings
(`NativeChatAutocompleteMenus.tsx`, `NativeChatPickerGroupHeading.tsx`) and the composer mention
hook (`native-chat-composer-room.ts`). The list order is bots, crew agents, chats found by their
name, other chats and terminals, then files. When either branch changes, merge both into it.

`dlux/glue-move-export` is the glue of `dlux/bot-move` and the bot export stack
(`dlux/bot-export-import`, `dlux/bot-export-full`, `dlux/bot-export-ui`). Both add to a bot's Computer
page (`BotSettingsSubpage.tsx`: the move, then the export), the CLI and RPC lists and the RPC params
catalog, and `dlux/bot-export-full` has copies of the move's package code
(`src/main/bots/moving/`): keep its copies where its fork PR says "Not the same". When one of them
changes, merge `dlux/bot-move` and `dlux/bot-export-ui` into it.
The chat records (`bot-move-chat-records.ts`, `-chat-records-runtime.ts`, `-chat-repair.ts`,
`bot-move-history.ts`) are only in `dlux/bot-move`: a full export still rebuilds its chats from the
transcript. To carry them there too, the export adds `botMoveChatRecordEntries` and the import calls
`layMovedChatRecords`.

`dlux/glue-chips-no-fold` is the glue of `dlux/item-chat-chips` and `dlux/activity-no-fold`. Both
change the body of the Activity comment card (`BotItemCommentCard.tsx`): the owner's words as chips,
and no clamp or fold. The resolution keeps the chips and drops the clamp. When either branch
changes, merge both into it.

`dlux/fork-setup` holds the glue of `dlux/fork-release-channel`: both change
`src/shared/updater/release-channel.ts` (the channel list, the fork's repo).
`merge-all.sh` merges it into `dlux/fork-setup` (the "Base" cell).

`dlux/profile-manager-icons` is also a glue branch: it merges `dlux/profile-icons` into
`dlux/profile-manager-app`. Both change the profile create code and the profile paths. When
`dlux/profile-icons` changes, merge it into `dlux/profile-manager-icons`.

## Default branch and front page

- `release/latest` is the default branch of `dluxhu/orca`, so the GitHub front page shows
  the shipped fork. Each release force-moves it. Nobody bases work on it.
- The front page text is `.github/README.md` (GitHub shows it before the root `README.md`).
  The root `README.md` stays upstream's, so the merge of a new stable tag never conflicts on it.
- `main` stays a clean copy of upstream, for upstream submissions. Fork pull requests target
  `upstream-stable` or a patch branch.

## Branch dlux/remote-control

Upstream candidate: the Claude Code chat mode, one unit. It has Remote Control in chat tabs,
`orca agent launch --resume <session-id>` and `orca agent launch --remote-control`. The
last two parts were the branches `dlux/chat-resume` (fork PR #9) and
`dlux/chat-resume-remote-control` (fork PR #15). They are merged into this branch, and the
release order does not list them. The branch is stacked on `dlux/launch-refusal-cause`.
Its PR on the fork holds the description, the files and the re-apply notes. Its check is in
the table above.

## Branch dlux/fork-release-channel

Fork-only. The release channel switcher (Option-click the "About" header in Settings > General)
lists only Stable. A fork version `<upstream version>+dlux.N` (before 1.4.329: `-dlux.N`) is the `stable` channel, so a fork
build gets the stable agent-state rules and release-asset policies, and `/releases/latest`
accepts it. Its PR on the fork holds the description, the files and the re-apply notes.

Semver ignores a build part, so `+dlux.N` needs our own order in two places: `compareAppVersions`
(`app-version.ts`, also used by `compareVersions` in `updater-fallback.ts`), and electron-updater's
`isUpdateAvailable`, in `config/patches/electron-updater@6.8.12.patch`. Without them an installed
`+dlux.1` is never offered `+dlux.2`. Any other build part compares as in semver. Re-apply: when
upstream changes that patch file, add our `out/AppUpdater.js` part again and put the file's sha256 into
`pnpm-lock.yaml` (three places). Every new compare of app versions goes through these functions. GitHub
writes the `+` as `%2B` in the Atom feed and as `+` in a redirect.

The fork's Nightly ended on 2026-11-30, because upstream stopped its daily builds
(stablyai/orca#52449). The `nightly/*` branches and the three Nightly prereleases stay as they
are. An installed Nightly is a separate app (`com.stablyai.orca.dlux.nightly`), so it cannot
update itself to a stable build: quit it, install Orca @dLux, and delete the Nightly app. Its
data is in `~/Library/Application Support/orca-dlux-nightly`.

## Branch dlux/profiles

Upstream candidate: upstream PRs [#49017](https://github.com/stablyai/orca/pull/49017) and
[#49018](https://github.com/stablyai/orca/pull/49018). App profiles: each profile is a separate
app with its own data, `~/.orca` and agent folders (`docs/fork/profiles-design.md`). It uses the
fork identity, so it is stacked on `dlux/fork-setup` and comes after it in the release order. To
update it, merge the new `dlux/fork-setup` into it. Its PR on the fork holds the description, the
files and the check.

A rebuild of a profile app after an Orca update hands its Keychain key to the new build with the
addon `native/macos-keychain-handoff` (design section 7, "The Keychain handoff"). After a change to
the refresh, the addon or Electron, run its proof on macOS:
`node_modules/.bin/bun native/macos-keychain-handoff/prove-handoff.ts <electron darwin zip> <folder with node_api.h>`.
It uses a scratch `HOME` with its own keychain and shows no window.

Since v1.4.323 upstream finds `~/.orca` with `orcaUserDir()`
(`src/main/credentials/orca-user-directory.ts`). It calls our `orcaHomeDir()`, so the files that use
it need no change of ours. A static test (`app-profile-home-paths.test.ts`) lists each raw path into
the home folder: after a merge, move a new one onto the helpers, or give the reason in the list.

## Branch dlux/quit-stops-login-job

Upstream candidate, stacked on `dlux/profile-manager`. With "Restart service at login" on, the
login job's `orca serve --supervise` waits in standby while another Orca holds the profile, and
starts a new serve once that one quits. Quit Completely now boots out that job first, so Orca
stays quit until the next login or until it is opened (dlux, 2026-12-12). Its PR on the fork
holds the description and the check.

## Branch dlux/profile-updates

Upstream candidate, stacked on `dlux/profile-manager`. A profile app runs the default app's code
through its links, so only the default app installs an update (dlux, 2026-12-12). A profile app
checks for a newer release and opens the default app, which offers it. Before it installs, the
default app asks once to close the running profile apps, runs their Quit Completely, and installs
only when all are closed. Its PR on the fork holds the description and the check.

After an in-app update the new version opens its window and the profile apps that the old one
closed (`src/main/app-profiles/app-profile-reopen.ts`; design section 7). ShipIt starts nothing for
a supervised serve, and upstream's supervisor starts only the serve. The window part reads
upstream's handoff file (`serve-update-handoff.json`), which the old version writes: after a base
move, check that upstream still writes it before the install and removes it only once the new serve
is ready. This part first ships in the release after 1.4.323-dlux.4.

It also owns the restart of a supervised serve, a profile's or the default app's own: every
`relaunchApp` leaves the start to the supervisor (`app-profile-serve-restart.ts`), and only the
fork's message offers a restart after an update. Upstream's prompt does not show there. This part
first shipped in 1.4.323-dlux.4.

First shipped in 1.4.306-dlux.5. The release pick conflicts with `dlux/quit-stops-login-job` in
`src/main/app-profiles/app-profile-startup.ts` (keep both `markProfileServe` calls with a job and
add the two imports of `./app-profile-update`) and with `dlux/profile-manager-app` in
`config/main-blocking-helper-baseline.txt` (keep the rows of both sides) and
`docs/fork/profiles-design.md` (keep the "Checked:" paragraph; the "Not done yet" line ends with the
update rule built as section 7 says).
rerere replays the resolution in the clone that built the release; in another clone, resolve it
the same way.

## Branch dlux/orcad-ended-container-lock

**What.** A server start takes over the lock of a server that ended in another container of the same
machine boot, when nothing listens on that server's socket in the data root, on a local disk, and
through the same mount. `orcad-lock-holder-socket.ts` has the proof and the start;
`orcad-lifecycle.ts` calls it. Every unclear answer keeps the refusal.

**Why.** Upstream [#70991](https://github.com/stablyai/orca/pull/70991) refuses a lock of the same boot
from another PID namespace. A killed container (`docker rm -f`, out of memory) then never came back.

**Known gap.** A server killed in the first moment after it takes the lock, before its socket exists
(about a second), leaves a lock that no start takes over. The way out by hand is in
`docs/fork/linux-server.md`, "A server that does not start after a kill".

**Re-apply.** Drop it when upstream takes over the lock of an ended container. The proof for it is
`smoke.sh`: a recreate after a kill, a refused second server, two replacements at once.

## Branch dlux/draft-indicator

**What.** A chat, session or bot task with an unsent draft shows a pencil on its sidebar row. A closed
group shows it for what it hides; an open group leaves it to the row inside. `sidebar/drafts/` has the
index of drafts and the pencil; `bots/bot-draft-holds.ts` says which bot row holds which draft.

**Known gap.** The sidebar sees only drafts typed on this computer (also for chats on a paired server).
Each client keeps its own drafts, so one typed on another computer or phone does not show.

**Re-apply.** The row components get one `DraftRow` or `DraftPencil` each. In `BotRowText.tsx` the pencil
goes right before the badge, outside the folder count of `dlux/bot-folder-unread`. After a merge, run the
fixture: a new kind of sidebar row needs its own `DraftRow`.

## Branch dlux/fork-setup

Fork-only. It is the top patch and is always last in the release order.

### Part 1: fork identity, shared profile

**What.** The fork has its own app name and bundle id, so it installs beside official Orca.
It uses the same userData folder as official Orca (`orca`), so the two apps share all
config files and stored sign-ins. Only one of them runs at a time: Electron's
single-instance lock is on that folder.

**Why.** Owner decision: switching between the two apps must be easy. Config file formats
do not change.

**Single source.** `src/shared/fork-identity.ts` holds every fork value. The other files only
read `FORK_IDENTITY`.

| Identity point                                                                          | Official Orca               | Orca @dLux                                  | File                                                                                                                                                                         |
| --------------------------------------------------------------------------------------- | --------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Product name (bundle name, Finder)                                                      | `Orca`                      | `Orca @dLux`                                | `config/electron-builder.config.cjs`                                                                                                                                         |
| Bundle id / appId                                                                       | `com.stablyai.orca`         | `com.stablyai.orca.dlux`                    | `config/electron-builder.config.cjs`                                                                                                                                         |
| Local-build contract appId (ShipIt cache, launchd `AssociatedBundleIdentifiers`)        | `com.stablyai.orca`         | `com.stablyai.orca.dlux`                    | `src/shared/remote-runtime/orcad-distribution/local-build-compatibility-contract.json`, `src/shared/remote-runtime/orcad-distribution/local-build-compatibility-contract.ts` |
| Main process compile cache folder (`~/Library/Caches/<appId>`)                          | `com.stablyai.orca`         | `com.stablyai.orca.dlux`                    | `config/build-plugins/main-cjs-entry-shim.ts`                                                                                                                                |
| Notification status helper bundle id (default)                                          | `com.stablyai.orca`         | `com.stablyai.orca.dlux`                    | `config/scripts/native-build/macos/build-notification-status-macos.mjs`                                                                                                      |
| Notification settings link, Focus silence check                                         | `com.stablyai.orca`         | `com.stablyai.orca.dlux`                    | `src/main/notifications/macos-notification-bundle-id.ts`                                                                                                                     |
| Name after ready (app name, About panel, menu title, Quit item), Windows AppUserModelId | `Orca`, `com.stablyai.orca` | `Orca @dLux`, `com.stablyai.orca.dlux`      | `src/main/startup/profile-startup/dev-instance-identity.ts`                                                                                                                  |
| "About Orca" and "Hide Orca" menu items                                                 | `Orca`                      | `Orca @dLux`                                | `src/main/menu/register-app-menu.ts` (`withForkName` from `src/shared/fork-identity.ts`)                                                                                     |
| Window title, in-app titlebar name                                                      | `Orca`                      | `Orca @dLux`                                | `src/main/window/createMainWindow.ts`, `src/renderer/index.html`, `src/renderer/src/app-shell/chrome/TitlebarLeftControls.tsx`                                               |
| TCC prompt watch: responsible bundle ids                                                | official ids                | adds `com.stablyai.orca.dlux` and `.helper` | `src/main/macos-permissions/macos-tcc-prompt-watch.ts`                                                                                                                       |
| Computer Use helper: trusted agent apps                                                 | official ids                | adds `com.stablyai.orca.dlux` and `.dlux.*` | `native/computer-use-macos/Sources/OrcaComputerUseMacOSCore/TrustedOrcaApplication.swift`                                                                                    |

**Keychain.** Electron takes the safeStorage Keychain item from the app name before
`ready`. A packaged build has no `productName` in its `package.json`, so that name is the
`package.json` `name`, `orca`. Official Orca uses the item service "orca Safe Storage",
account "orca Key". The fork keeps `name: orca` and does not rename itself before ready
(`shouldApplyPreReadyAppName` stays upstream), so it uses the same item and reads the
encrypted values in the shared profile. It sets the name `Orca @dLux` only after ready.
macOS asks once to let Orca @dLux use that item, because the code signatures differ. Click
"Always Allow". From 1.4.292-dlux.1 on, releases are notarized and have the hardened runtime; the
first start of a release whose signature changed can ask once more: click "Always Allow" again. After a
Deny, restart Orca and allow it before you save a password or key: a run without the Keychain key
stores a new one unencrypted. If no prompt appears on the first fork launch, the fork made a new key:
stop and do not save sign-ins in the fork.

**userData.** Electron takes the default userData folder from the same `name`:
`~/Library/Application Support/orca` on macOS. A packaged fork launch pins that default
folder as an explicit override (`configureDevUserDataPath` in
`src/main/startup/configure-process.ts`), unless `--user-data-dir` is given. The reason:
Electron recomputes the default userData from the app name, and the post-ready rename to
`Orca @dLux` would move it to a new folder. The app code does not call `setPath` after
ready, but Electron can recompute the path at any later `setPath`. On Windows,
`ensureWindowsAppDataPath` sets userData from `app.getName()` before any rename, which is
also `orca`, so the folder is the same as official Orca's. Windows is not tested on a real
machine yet.

**Known gap: Linux.** Linux is not tested. On a case-sensitive file system the paired-runtime
list may not be shared: official Orca can read `~/.config/Orca` after its own rename, while
the fork stays on `~/.config/orca`.

**Not changed on purpose.**

- The userData folder, the CLI runtime metadata and socket, the serve launchd labels, the
  logs folder and the offline hook paths: all stay official Orca's, because the profile is
  shared.
- The `orca://` URL scheme. Pairing codes, plugin links and skill links use `orca://`, and the
  parsers check for it. Both apps register it, and macOS opens the links in one of them.
- The `orca` command, on the user PATH and inside the app terminals. Both apps register
  `orca`; the last one to register owns the link. Settings > Command line says when
  Register replaces the link of the other app (branch `dlux/cli-link-notice`).
- Helper bundle ids (`com.stablyai.orca.computer-use`), dev-build names (`orca-dev`,
  `Orca Dev`) and the headless `orcad` paths.
- The press-and-hold check already accepts `com.stablyai.orca.*` ids.

**Re-apply.** On a conflict, keep the upstream change and put `FORK_IDENTITY.<field>` back in
place of the upstream literal. Never add `extraMetadata.name` or a pre-ready rename for
packaged builds: both change the Keychain item and the userData folder. To find
new bundle id literals that upstream added, run:

```sh
git grep -nE "com\.stablyai\.orca['\"]" -- src config native ':!*.test.*'
```

### Part 2: update feed

**What.** The auto-updater reads the releases of `dluxhu/orca` for every channel (stable, RC,
hourly, adhoc). electron-builder publishes to `dluxhu/orca`.

**Why.** An upstream build has the upstream identity. It must never replace the fork.
Upstream data feeds (agent-state rules, WSL hosts policy) still read `stablyai/orca`
through `MAIN_RELEASE_REPO`.

**Files.**

- `src/shared/updater/release-channel.ts` (`APP_RELEASE_REPO`, the channel map, the release-notes link)
- `src/main/updater/lifecycle/updater-setup.ts`
- `src/main/updater/releases/updater-prerelease-feed.ts`
- `src/main/updater/releases/updater-release-readiness.ts`
- `config/electron-builder.config.cjs` (`publish`)
- `config/dev-app-update.yml`

**Re-apply.** Replace each new `github.com/stablyai/orca/releases` literal in updater code with
`APP_RELEASE_REPO`. Then update the test URLs:

```sh
git grep -lE "github.com/stablyai/orca/releases" -- 'src/main/updater/*' \
  | xargs sed -i '' 's#github.com/stablyai/orca/releases#github.com/dluxhu/orca/releases#g'
```

### Part 3: fork documents and release script

**What.** The fork front page `.github/README.md`, this file,
`config/scripts/fork/build-release.sh`, `config/scripts/fork/graft-orcad-template-targets.mjs`
and the release helpers in `config/scripts/fork/release-tools/` (see "Steps for a new upstream stable
tag" and "Release steps"). The graft script refuses an upstream app of another version and a
file that does not match upstream's manifest. Its test went with upstream's fixture at v1.4.323; the
build runs the template check for every target. The release helpers' test is
`config/scripts/fork/release-tools/release.test.sh` (the merge plan, `merge.sh` and `combine.sh`).

The phone page fence (`MOBILE_WEB_APP_BUNDLE_MAX_EAGER_BYTES` in
`config/scripts/build/mobile-web-app/verify-mobile-web-app-bundle.mjs`) has 32 KiB more for the
phone page code of the fork patches. Re-apply: keep upstream's new value and add `+ 32 * 1024`.

### Part 4: headless orcad Electron fallback

**What.** On macOS, `installedElectronCandidates` in
`src/main/orcad/browser-providers/orcad-browser-provider.ts` lists only the fork's bundle:
`/Applications/Orca @dLux.app/Contents/MacOS/Orca @dLux` and the same path in `~/Applications`.
The names come from `FORK_IDENTITY.productName`.

**Why.** Upstream lists `Orca.app/Contents/MacOS/Orca`. With both apps installed, the fork's
headless orcad then starts official Orca's Electron, which is another version. With only the
fork installed, it finds no Electron. The Windows and Linux paths stay upstream's.

**Re-apply.** Keep the darwin branch marked "Fork patch". The test is the
`installedElectronCandidates` case in `src/main/orcad/browser-providers/orcad-browser-provider.test.ts`.

### Part 5: Linux server tarball and Docker image

**What.** `.github/workflows/fork-server-release.yml` runs on a push of `release/<version>` (or by hand
with a tag, and on `ci/combined-*`). It builds `orca-server-linux-{x64,arm64}.tar.gz` with upstream's
`orca-server-artifact.yml`, builds `config/docker/orca-server/Dockerfile` from the x64 tarball and
runs `config/docker/orca-server/smoke.sh` (pair, a worktree terminal, a recreate after a kill, a
refused second server, two replacements at once). `publish.sh` attaches the tarballs of that run and
`orca-server-sha256sums.txt` to the release. When the release is published, the workflow pushes
`ghcr.io/dluxhu/orca-server:<base>-dlux.<N>` (a Docker tag cannot have a `+`). How to run and update a container:
`docs/fork/linux-server.md`.

**Why.** Upstream's server tarball is upstream code; a fork server needs the fork patches.
Fork-only release plumbing, not offered upstream.

**Re-apply.** New files only. When upstream changes `orca-server-artifact.yml` inputs or the
tarball layout (`bin/orca-ide`), follow it in the workflow and the Dockerfile.

### Test changes

`src/main/startup/fork-identity.test.ts` checks the fork values end to end. Upstream v1.4.272
deleted the upstream tests that this branch changed only for their expected fork literals.

### Check

```sh
pnpm install
pnpm run typecheck
pnpm run lint
pnpm exec vitest run --config config/vitest.config.ts --maxWorkers=2 src/main/startup src/main/cli src/main/menu src/main/macos-permissions src/main/updater src/shared src/main/local-builds src/main/daemon/executable-host config/scripts/fork src/main/orcad/browser-providers/orcad-browser-provider.test.ts src/cli/runtime/profile/metadata.fork.test.ts
swift test --package-path native/computer-use-macos --filter TrustedOrcaApplicationTests
config/scripts/fork/build-release.test.sh
config/scripts/fork/release-tools/release.test.sh
```

By hand, on macOS, with official Orca signed in first:

1. Quit official Orca. Start Orca @dLux. macOS asks to allow access to "orca Safe Storage":
   click "Always Allow". No prompt means a new key was made: stop.
2. A stored sign-in (for example a GitHub account) works in Orca @dLux.
3. Quit Orca @dLux. Start official Orca. The same sign-in still works.
4. The menu bar, About panel and window title say "Orca @dLux".

### Files

Source and config (24): `src/shared/fork-identity.ts` (new), `config/scripts/fork/build-release.sh` (new),
`config/scripts/fork/graft-orcad-template-targets.mjs` (new), `config/scripts/fork/release-tools/` (new),
`src/main/startup/configure-process.ts`, `config/electron-builder.config.cjs`,
`config/dev-app-update.yml`, `config/scripts/native-build/macos/build-notification-status-macos.mjs`,
`src/main/startup/profile-startup/dev-instance-identity.ts`, `src/main/menu/register-app-menu.ts`,
`src/main/window/createMainWindow.ts`, `src/renderer/index.html`,
`src/renderer/src/app-shell/chrome/TitlebarLeftControls.tsx`,
`src/main/macos-permissions/macos-tcc-prompt-watch.ts`,
`src/shared/remote-runtime/orcad-distribution/local-build-compatibility-contract.json`,
`src/shared/remote-runtime/orcad-distribution/local-build-compatibility-contract.ts`,
`src/main/notifications/macos-notification-bundle-id.ts`, `config/build-plugins/main-cjs-entry-shim.ts`,
`src/shared/updater/release-channel.ts`, `src/main/updater/lifecycle/updater-setup.ts`,
`src/main/updater/releases/updater-prerelease-feed.ts`,
`src/main/updater/releases/updater-release-readiness.ts`,
`src/main/orcad/browser-providers/orcad-browser-provider.ts`, `.github/workflows/pr.yml`
(the package job reads the Linux `/opt` folder from `productName`),
`native/computer-use-macos/Sources/OrcaComputerUseMacOSCore/TrustedOrcaApplication.swift`.

Tests (21): `src/main/startup/fork-identity.test.ts` (new),
`config/scripts/fork/release-tools/release.test.sh` (new),
`src/cli/runtime/profile/metadata.fork.test.ts` (new),
`native/computer-use-macos/Tests/OrcaComputerUseMacOSTests/TrustedOrcaApplicationTests.swift` (new),
`config/scripts/fork/build-release.test.sh` (new),
`src/main/startup/fork-identity-electron.test.ts` (new),
`src/main/orcad/browser-providers/orcad-browser-provider.test.ts` (Part 4) and the 14 files in
"Test changes".

The macOS CLI launcher and the CLI link notice are their own branches:
`dlux/cli-wrapper-exec` and `dlux/cli-link-notice`. This branch is stacked on both. It has no
change of its own in their files.

Documents (2): `.github/README.md` (new), `docs/fork/PATCHES.md` (new).
