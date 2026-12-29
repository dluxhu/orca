// Sender signatures for local webhooks: the senders Orca Cloud checks natively (WEBHOOK_ADAPTERS),
// each checked with the secret the owner set on the hook, as the sender's own docs describe.
import { createHmac, randomBytes } from 'node:crypto'
import type { IncomingHttpHeaders } from 'node:http'
import type { WebhookAdapterId } from '../../../shared/connector-webhook-contract'
import { keyMatches } from './local-webhook-records'

// How far a signed timestamp may be from now, as each sender's own verifier allows.
const STRIPE_TOLERANCE_S = 300
const STANDARD_TOLERANCE_S = 300
const LINEAR_TOLERANCE_MS = 60_000

/** A secret Orca makes: Standard Webhooks' whsec_ form, which GitHub takes as it is. */
export const newSigningSecret = (): string => `whsec_${randomBytes(32).toString('base64')}`

/** A Standard Webhooks secret's key bytes, or null when it isn't one (whsec_ is optional). */
export function standardWebhookKey(secret: string): Buffer | null {
  const encoded = secret.startsWith('whsec_') ? secret.slice('whsec_'.length) : secret
  const key = Buffer.from(encoded, 'base64')
  return /^[A-Za-z0-9+/]+={0,2}$/.test(encoded) && key.length > 0 ? key : null
}

const hmac = (key: string | Buffer, ...parts: (string | Buffer)[]) => {
  const mac = createHmac('sha256', key)
  for (const part of parts) {
    mac.update(part)
  }
  return mac
}

const header = (headers: IncomingHttpHeaders, name: string): string => {
  const value = headers[name]
  return typeof value === 'string' ? value : ''
}

/** Whether any candidate is the expected signature, each compared in constant time. */
const anyMatches = (candidates: string[], expected: string) =>
  candidates.some((candidate) => keyMatches(candidate, expected))

/** `name=value` pairs of a comma-separated header, values of one name in order. */
function pairs(value: string, name: string): string[] {
  return value.split(',').flatMap((part) => {
    const [key, ...rest] = part.trim().split('=')
    return key === name && rest.length > 0 ? [rest.join('=')] : []
  })
}

const withinSeconds = (timestamp: string, nowMs: number, toleranceS: number) =>
  /^\d+$/.test(timestamp) && Math.abs(nowMs / 1000 - Number(timestamp)) <= toleranceS

/** Whether the request carries the sender's valid signature over this exact body. */
export function signatureValid(
  adapter: WebhookAdapterId,
  secret: string,
  headers: IncomingHttpHeaders,
  body: Buffer,
  now: number
): boolean {
  switch (adapter) {
    case 'github':
      return anyMatches(
        [header(headers, 'x-hub-signature-256')],
        `sha256=${hmac(secret, body).digest('hex')}`
      )
    case 'sentry':
      // Sentry-Hook-Timestamp is not signed, so it can't bound a replay.
      return anyMatches(
        [header(headers, 'sentry-hook-signature')],
        hmac(secret, body).digest('hex')
      )
    case 'pagerduty':
      return anyMatches(
        pairs(header(headers, 'x-pagerduty-signature'), 'v1'),
        hmac(secret, body).digest('hex')
      )
    case 'linear':
      return (
        anyMatches([header(headers, 'linear-signature')], hmac(secret, body).digest('hex')) &&
        linearTimestampFresh(body, now)
      )
    case 'stripe': {
      const value = header(headers, 'stripe-signature')
      const timestamp = pairs(value, 't')[0] ?? ''
      return (
        withinSeconds(timestamp, now, STRIPE_TOLERANCE_S) &&
        anyMatches(pairs(value, 'v1'), hmac(secret, `${timestamp}.`, body).digest('hex'))
      )
    }
    case 'standard': {
      const key = standardWebhookKey(secret)
      const id = header(headers, 'webhook-id')
      const timestamp = header(headers, 'webhook-timestamp')
      if (!key || !id || !withinSeconds(timestamp, now, STANDARD_TOLERANCE_S)) {
        return false
      }
      const candidates = header(headers, 'webhook-signature')
        .split(' ')
        .flatMap((part) => (part.startsWith('v1,') ? [part.slice(3)] : []))
      return anyMatches(candidates, hmac(key, `${id}.${timestamp}.`, body).digest('base64'))
    }
  }
}

/** Linear signs the body, whose webhookTimestamp (ms) bounds a replay. */
function linearTimestampFresh(body: Buffer, now: number): boolean {
  try {
    const parsed: unknown = JSON.parse(body.toString('utf8'))
    const timestamp =
      typeof parsed === 'object' && parsed !== null && 'webhookTimestamp' in parsed
        ? parsed.webhookTimestamp
        : undefined
    return typeof timestamp === 'number' && Math.abs(now - timestamp) <= LINEAR_TOLERANCE_MS
  } catch {
    return false
  }
}
