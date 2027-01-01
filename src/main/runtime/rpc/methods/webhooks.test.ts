import { describe, expect, it } from 'vitest'
import type { WebhookHostService } from '../../../webhooks/webhook-host-service'
import { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../dispatcher'
import { WEBHOOK_METHODS } from './webhooks'

const HOOK = 'wh_AAAAAAAAAAAAAAAA'

const PAIRED = {
  authenticatedCallerFingerprint: 'fp',
  pairedDeviceId: 'dev',
  clientKind: 'runtime'
} as const

async function dispatch(
  runtime: OrcaRuntimeService,
  method: string,
  context: Parameters<RpcDispatcher['dispatch']>[1] = { caller: { kind: 'desktop' } }
) {
  const response = await new RpcDispatcher({ runtime, methods: WEBHOOK_METHODS }).dispatch(
    { id: 'w', authToken: 'local', method, params: { hookId: HOOK } },
    context
  )
  return response.ok ? { ok: true } : { ok: false, code: response.error.code }
}

// Copy URL on the card (desktop or a paired client) words the host's refusal only by its code.
describe('webhooks.reveal', () => {
  it('answers the desktop and a paired client', async () => {
    const runtime = new OrcaRuntimeService(null)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reveal alone is called.
    runtime.parts.commands.automations.setWebhooks({
      reveal: async () => ({ key: 'k', url: 'http://x/hooks/h/k' })
    } as unknown as WebhookHostService)
    expect(await dispatch(runtime, 'webhooks.reveal')).toEqual({ ok: true })
    expect(await dispatch(runtime, 'webhooks.reveal', PAIRED)).toEqual({ ok: true })
  })

  it.each(['webhook_not_found', 'webhooks_unavailable'])(
    'keeps the host code %s instead of runtime_error',
    async (code) => {
      const runtime = new OrcaRuntimeService(null)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reveal alone is called.
      runtime.parts.commands.automations.setWebhooks({
        reveal: async () => {
          throw new Error(code)
        }
      } as unknown as WebhookHostService)
      expect(await dispatch(runtime, 'webhooks.reveal')).toEqual({ ok: false, code })
    }
  )
})
