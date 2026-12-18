import assert from 'node:assert/strict'
import { test } from 'node:test'
import { acknowledgeOnSlack, approvePr, mergePr, postOnSlack, replyOnSlack } from '../actions.ts'
import { checkSlackTarget } from '../claude.ts'
import { slackLink } from '../engine.ts'
import { sortRows, rel, type Row } from '../format.ts'

test('approve refuses anything that is not a plain owner/repo and number', async () => {
  await assert.rejects(approvePr('acme; rm -rf', 'app', 1), /bad PR reference/)
  await assert.rejects(approvePr('acme', 'app', 1.5), /bad PR reference/)
  await assert.rejects(approvePr('acme', '../app', 1), /bad PR reference/)
})

test('merge refuses anything that is not a plain owner/repo and number', async () => {
  await assert.rejects(mergePr('acme; rm -rf', 'app', 1), /bad PR reference/)
  await assert.rejects(mergePr('acme', 'app', 1.5), /bad PR reference/)
})

test('Slack actions refuse bad channels and timestamps before doing anything', async () => {
  await assert.rejects(acknowledgeOnSlack('team reviews', '1700000000.000100', '', 'hi'), /bad Slack channel/)
  await assert.rejects(acknowledgeOnSlack('team-reviews', 'abc', '', 'hi'), /timestamp/)
  await assert.rejects(replyOnSlack('team-reviews', '', '', 'hi'), /timestamp/)
  assert.throws(() => checkSlackTarget('x y'), /bad Slack channel/)
})

test('a new Slack message must be a single line', async () => {
  await assert.rejects(postOnSlack('team-reviews', 'one\ntwo'), /single line/)
  await assert.rejects(postOnSlack('team-reviews', 'one\r\ntwo'), /single line/)
})

test('Slack links need a channel id and a well formed timestamp', () => {
  assert.equal(slackLink('team-reviews', '', '1700000000.000100'), '')
  assert.equal(slackLink('team-reviews', 'C0ABCDEF1', 'soon'), '')
  assert.equal(slackLink('team-reviews', 'C0ABCDEF1', '1700000000.000100'), 'https://slack.com/app_redirect?channel=C0ABCDEF1&message_ts=1700000000.000100')
})

test('rows sort newest request first and ages are compact', () => {
  const row = (ts: string) => ({ req: { slackTs: ts } }) as Row
  assert.deepEqual(sortRows([row('1'), row('3'), row('2')]).map((r) => r.req.slackTs), ['3', '2', '1'])
  assert.equal(rel(30), '1m')
  assert.equal(rel(7200), '2h')
  assert.equal(rel(3 * 86400), '3d')
  assert.equal(rel(Number.NaN), '')
})

test('thread replies and approval acknowledgements refuse multi-line text and bad targets', async () => {
  await assert.rejects(replyOnSlack('team-reviews', '1700000000.000100', 'https://x', 'a\nb'), /single line/)
  await assert.rejects(replyOnSlack('team-reviews', 'bad', 'https://x', 'hi'), /timestamp/)
  await assert.rejects(acknowledgeOnSlack('team-reviews', '1700000000.000100', 'https://x', 'a\nb'), /single line/)
  await assert.rejects(acknowledgeOnSlack('bad channel', '1700000000.000100', 'https://x', 'hi'), /bad Slack channel/)
})
