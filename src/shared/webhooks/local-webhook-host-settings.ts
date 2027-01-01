// The host-owned local webhook settings; host-owned-settings.ts spreads them into its list.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { isLocalWebhookBindAddress } from './local-webhook-bind-address'

export const LOCAL_WEBHOOK_HOST_SETTINGS = {
  // The host runs the local webhook listener (shared/webhooks/local-webhook-settings.ts).
  localWebhooksEnabled: { schema: lazyZodSchema(() => z.boolean()), fallback: false },
  // An IP literal, or empty for the default: a name the listener can't bind would leave no route.
  localWebhooksBindAddress: {
    schema: lazyZodSchema(() =>
      z
        .string()
        .max(256)
        .refine((value) => value.trim() === '' || isLocalWebhookBindAddress(value))
    ),
    fallback: '127.0.0.1'
  },
  localWebhooksPort: {
    schema: lazyZodSchema(() => z.number().int().min(1).max(65535)),
    fallback: 6790
  },
  localWebhooksPublicUrl: { schema: lazyZodSchema(() => z.string().max(2048)), fallback: '' }
}
