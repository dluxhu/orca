// What a move tells its owner and its two bots: the update checklist (registrations don't follow a
// bot), the old bot's and the new bot's turns, in the order the move takes them.

/** What the bot is linked to on the old computer, read when the move is proposed. */
export type BotMoveFacts = {
  slackWorkspaces: number
  linearWorkspaces: number
  github: boolean
  googleAccounts: boolean
  /** Event automations: made again by the owner. */
  automations: string[]
  /** Scheduled automations: made again, turned off, by the move. */
  carriedAutomations?: string[]
  /** Folders in the home that are workspaces: not moved. */
  workspaces: string[]
  handedPairedWorkspaces: number
}

/** The update list: what registers again on the new computer, with this bot's own links named. */
export function botMoveChecklist(facts: BotMoveFacts, target: string): string[] {
  return [
    ...(facts.slackWorkspaces
      ? [`Slack: authorize the bot again on ${target} (${facts.slackWorkspaces} workspace(s)).`]
      : []),
    ...(facts.linearWorkspaces ? [`Linear: connect again on ${target}.`] : []),
    ...(facts.github ? [`GitHub: connect again on ${target}.`] : []),
    ...(facts.googleAccounts
      ? [
          `Google: sign in again on ${target} for each account, and turn on the bot's Google access.`
        ]
      : []),
    // Sealed under this computer's keychain, so they never travel: their names show in the bot's Tools.
    `Saved tool keys: paste each again on ${target}.`,
    ...(facts.carriedAutomations?.length
      ? [
          `Automations come back turned off on ${target}; turn on each you want: ${facts.carriedAutomations.join(', ')}.`
        ]
      : []),
    ...(facts.automations.length
      ? [`Automations: create again on ${target}: ${facts.automations.join(', ')}.`]
      : []),
    ...(facts.workspaces.length || facts.handedPairedWorkspaces
      ? [
          `Workspaces handed to the bot stay; hand them again on ${target}${facts.workspaces.length ? ` (${facts.workspaces.join(', ')})` : ''}.`
        ]
      : []),
    `Webhooks get new URLs and secrets on ${target}; give each sender the new ones.`,
    `Mail sent with --on to the old computer isn't forwarded: change it to --on ${target}.`,
    'The bot has a new id: update anything outside Orca that stored the old one.',
    `The agent's own sign-in on ${target}, if it isn't signed in there yet.`
  ]
}

export function botMoveProposalText(
  name: string,
  target: string,
  bytes: number,
  checklist: string[]
): string {
  return [
    `Move ${name} to ${target}? About ${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB: its soul, memory, skills, items and chats.`,
    `${name} becomes "${name} (old)" here and only answers questions; the new ${name} on ${target} takes over once its package is in.`,
    'After the move:',
    ...checklist.map((line) => `- ${line}`)
  ].join('\n')
}

export function botMoveOldTurn(input: { oldName: string; name: string; target: string }): string {
  return [
    `You are moving to ${input.target}. Here you are now "${input.oldName}": you take no new work, run no automations, and only answer questions from the new ${input.name} and your owner.`,
    `The new ${input.name} on ${input.target} will write to you to choose how to carry your package. When it does, answer with every way you can put a file where ${input.target} can take it, from commands that actually ran, not guesses: \`orca bot connectors\`, ssh/scp/rsync to ${input.target}, Tailscale file sending, Google Drive, a shared folder, and say which of the new bot's ways you can use. For each channel you both have, put a small test file there and tell the new bot where; it reports the file's hash back.`,
    `Once the new bot tells you the owner confirmed a channel, run \`orca bot move pack\`. It prints where the package is. If the channel is the Orca connection, run \`orca bot move carry\`, which puts it in the new bot's inbox (run it again if it stops); otherwise carry that file over the channel. Then tell the new bot, with \`orca orchestration send --on ${input.target} --to "bot:${input.name}" --type question\`.`,
    'After that, answer its questions about anything the package didn’t explain, from your memory, chats and items. Delete the package from the channel and the outbox when it asks.'
  ].join('\n\n')
}

export function botMoveNewTurn(input: {
  name: string
  oldName: string
  source: string
  inbox: string
}): string {
  return [
    `You are ${input.name}, moving here from ${input.source}, where you are now "${input.oldName}". You don't take work yet: first your package comes over.`,
    `Choose with ${input.oldName} how to carry it. List every way this computer can take a file from ${input.source}, from commands that actually ran: \`orca bot connectors\`, ssh/scp/rsync from ${input.source}, Tailscale file sending, Google Drive, a shared folder; mark the ones that are one setup step away. The Orca connection between the two computers always works (\`orca bot move carry\` on the old side), though SSH is faster for a large package; so does your owner copying the file by hand. Send your list to ${input.oldName} (\`orca bot list\` shows how to reach it on ${input.source}); it answers with its own. A channel counts only when both ends work: test each with a small file and compare its hash.`,
    `Then propose one: \`orca bot move propose-channel --channel "<channel>" --reason "<why>"\`, with \`--ready\` for each other tested channel and \`--setup\` for each one a step away. Prefer SSH, then Google Drive, then the rest by speed and how few third parties see the file, unless something else fits better. Your owner confirms on the card; tell ${input.oldName} once they did.`,
    `When ${input.oldName} says where the package is, fetch it into ${input.inbox} and run \`orca bot move unpack\`. A package that fails its check is deleted; carry it again.`
  ].join('\n\n')
}

export function botMoveStartedTurn(input: {
  source: string
  oldName: string
  numbers: Record<number, number>
  /** The note in the home that keeps the renumbering, when there is one. */
  numbersNote?: string | null
  checklist: string[]
  heldMail: string[]
}): string {
  const renumbered = Object.entries(input.numbers).filter(([from, to]) => Number(from) !== to)
  return [
    `You moved here from ${input.source}. Your home, items and chats came with you; you take work again now.`,
    `${input.oldName} stays on ${input.source} for questions about anything the package didn’t explain (\`orca bot list\` shows how to reach it). First ask it to delete the package from the channel and its outbox.`,
    ...(renumbered.length
      ? [
          `Your items have new numbers here: ${renumbered.map(([from, to]) => `#${from} is #${to}`).join(', ')}.${input.numbersNote ? ` This list is kept in ${input.numbersNote} in your home.` : ''}`
        ]
      : []),
    [
      'What doesn’t follow a bot, for your owner to update:',
      ...input.checklist.map((line) => `- ${line}`)
    ].join('\n'),
    ...(input.heldMail.length
      ? [
          [
            `Mail that was waiting for you on ${input.source} when the move started (its senders can't get a reply through it; reach them again if it needs one):`,
            ...input.heldMail
          ].join('\n\n')
        ]
      : [])
  ].join('\n\n')
}
