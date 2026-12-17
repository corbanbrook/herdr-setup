import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseScanReply } from '../slack.ts'

const ALLOWED = ['team-reviews']
const item = { owner: 'acme', repo: 'app', number: 12, channel: 'team-reviews', channelId: 'C0ABCDEF1', requester: 'Sam', slackTs: '1700000000.000100', text: 'pls review' }

test('reads the object form with channel ids', () => {
  const out = parseScanReply(JSON.stringify({ channels: [{ name: '#team-reviews', id: 'C0ABCDEF1' }], requests: [item] }), ALLOWED)
  assert.deepEqual(out.channels, { 'team-reviews': 'C0ABCDEF1' })
  assert.equal(out.requests[0]?.slackTs, '1700000000.000100')
  assert.equal(out.requests[0]?.channelId, 'C0ABCDEF1')
})

test('still reads a bare array and tolerates prose around the JSON', () => {
  const out = parseScanReply(`Here you go:\n${JSON.stringify([item])}\nDone.`, ALLOWED)
  assert.equal(out.requests.length, 1)
  assert.deepEqual(out.channels, {})
})

test('drops channels that are not configured or have malformed ids', () => {
  const out = parseScanReply(JSON.stringify({ channels: [{ name: 'other', id: 'C0ABCDEF1' }, { name: 'team-reviews', id: 'nope' }], requests: [] }), ALLOWED)
  assert.deepEqual(out.channels, {})
})

test('falls back to the first configured channel and drops a bad channel id', () => {
  const out = parseScanReply(JSON.stringify([{ ...item, channel: 'elsewhere', channelId: 'bad' }]), ALLOWED)
  assert.equal(out.requests[0]?.channel, 'team-reviews')
  assert.equal(out.requests[0]?.channelId, undefined)
})

test('skips entries without a usable PR reference', () => {
  const out = parseScanReply(JSON.stringify([{ ...item, number: 'x' }, { ...item, owner: '' }, item]), ALLOWED)
  assert.equal(out.requests.length, 1)
})

test('rejects a reply with no JSON', () => {
  assert.throws(() => parseScanReply('I could not read Slack.', ALLOWED), /no JSON/)
})

test('keeps the thread parent ts when given and drops a malformed one', () => {
  const out = parseScanReply(JSON.stringify([{ ...item, threadTs: '1699999999.000001' }, { ...item, number: 13, threadTs: 'x' }]), ALLOWED)
  assert.equal(out.requests[0]?.threadTs, '1699999999.000001')
  assert.equal(out.requests[1]?.threadTs, undefined)
})
