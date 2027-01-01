import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { WebhookHostService } from '../webhooks/webhook-host-service'

/** Gives the host its webhooks, starts them and keeps them on each change; returns their stop. */
export function startHostWebhooks(
  { parts }: Pick<OrcaRuntimeService, 'parts'>,
  webhooks: WebhookHostService,
  composio: { soon: () => void } | null
): () => void {
  parts.commands.automations.setWebhooks(webhooks)
  parts.events.clientEvents.on(
    (event) => {
      if (event.type === 'automationsChanged' || event.type === 'reposChanged') {
        webhooks.changed()
      }
      // A deleted bot, hook or automation leaves Composio triggers to remove.
      if (event.type === 'automationsChanged') {
        composio?.soon()
      }
    },
    { consumesTerminalSideEffects: false }
  )
  parts.bots.onBotsWritten(() => webhooks.botsWritten())
  void webhooks.start()
  return () => webhooks.stop()
}
