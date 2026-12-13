import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { WebhookAdapterId } from '../../../shared/connector-webhook-contract'
import { newSigningSecret, signatureValid, standardWebhookKey } from './local-webhook-signatures'

const NOW = 1_800_000_000_000
const NOW_S = NOW / 1000
const SECRET = 'test-signing-secret'
const hex = (key: string | Buffer, data: string) =>
  createHmac('sha256', key).update(data).digest('hex')

type Case = {
  adapter: WebhookAdapterId
  secret: string
  body: string
  headers: (body: string, secret: string) => Record<string, string>
}

const linearBody = (at: number) => JSON.stringify({ action: 'create', webhookTimestamp: at })
const standardSecret = `whsec_${Buffer.from('a standard webhooks test key').toString('base64')}`
const standardHeaders = (body: string, secret: string, at = NOW_S) => {
  const key = standardWebhookKey(secret) ?? Buffer.alloc(0)
  const mac = createHmac('sha256', key).update(`msg_1.${at}.${body}`).digest('base64')
  return {
    'webhook-id': 'msg_1',
    'webhook-timestamp': String(at),
    'webhook-signature': `v1,${mac}`
  }
}

// Each sender's signature as its own docs build it.
const CASES: Case[] = [
  {
    adapter: 'github',
    secret: SECRET,
    body: '{"action":"opened"}',
    headers: (body, secret) => ({ 'x-hub-signature-256': `sha256=${hex(secret, body)}` })
  },
  {
    adapter: 'sentry',
    secret: SECRET,
    body: '{"action":"created"}',
    headers: (body, secret) => ({ 'sentry-hook-signature': hex(secret, body) })
  },
  {
    adapter: 'pagerduty',
    secret: SECRET,
    body: '{"event":{"event_type":"incident.triggered"}}',
    // A rotated PagerDuty secret signs with both: any v1 may match.
    headers: (body, secret) => ({
      'x-pagerduty-signature': `v1=${hex('old secret', body)},v1=${hex(secret, body)}`
    })
  },
  {
    adapter: 'linear',
    secret: SECRET,
    body: linearBody(NOW - 1000),
    headers: (body, secret) => ({ 'linear-signature': hex(secret, body) })
  },
  {
    adapter: 'stripe',
    secret: SECRET,
    body: '{"id":"evt_1","type":"charge.succeeded"}',
    headers: (body, secret) => ({
      'stripe-signature': `t=${NOW_S},v1=${hex(secret, `${NOW_S}.${body}`)},v0=ignored`
    })
  },
  { adapter: 'standard', secret: standardSecret, body: '{"type":"ping"}', headers: standardHeaders }
]

const valid = (
  adapter: WebhookAdapterId,
  secret: string,
  headers: Record<string, string>,
  body: string
) => signatureValid(adapter, secret, headers, Buffer.from(body), NOW)

describe('local webhook sender signatures', () => {
  it.each(CASES)('$adapter: takes a good signature, refuses a tampered one', (c) => {
    const headers = c.headers(c.body, c.secret)
    expect(valid(c.adapter, c.secret, headers, c.body)).toBe(true)
    // A changed body, a wrong secret, or no signature at all.
    expect(valid(c.adapter, c.secret, headers, `${c.body} `)).toBe(false)
    expect(valid(c.adapter, c.secret, c.headers(c.body, `${c.secret}x`), c.body)).toBe(false)
    expect(valid(c.adapter, c.secret, {}, c.body)).toBe(false)
  })

  it("matches GitHub's published example signature", () => {
    const headers = {
      'x-hub-signature-256':
        'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17'
    }
    expect(valid('github', "It's a Secret to Everybody", headers, 'Hello, World!')).toBe(true)
  })

  it('refuses a replay outside the sender’s window', () => {
    const old = NOW_S - 301
    const body = '{"id":"evt_1"}'
    const stripe = { 'stripe-signature': `t=${old},v1=${hex(SECRET, `${old}.${body}`)}` }
    expect(valid('stripe', SECRET, stripe, body)).toBe(false)
    expect(
      valid('standard', standardSecret, standardHeaders(body, standardSecret, old), body)
    ).toBe(false)
    const stale = linearBody(NOW - 61_000)
    expect(valid('linear', SECRET, { 'linear-signature': hex(SECRET, stale) }, stale)).toBe(false)
  })

  it('makes secrets Standard Webhooks and GitHub both take', () => {
    const secret = newSigningSecret()
    expect(standardWebhookKey(secret)).toHaveLength(32)
    expect(standardWebhookKey('whsec_not base64!')).toBeNull()
    expect(newSigningSecret()).not.toBe(secret)
  })
})
