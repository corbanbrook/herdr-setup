import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseConfig } from '../config.ts'

const ok = { slackChannels: ['#team-reviews'], githubRepos: ['acme/app'] }
const parse = (raw: Record<string, unknown> = {}, env: NodeJS.ProcessEnv = {}) => parseConfig({ ...ok, ...raw }, env)

test('channel names are normalised and the request channel defaults to the first', () => {
  const c = parse()
  assert.deepEqual(c.slackChannels, ['team-reviews'])
  assert.equal(c.requestChannel, 'team-reviews')
})

test('unknown settings are rejected so typos do not pass silently', () => {
  assert.throws(() => parse({ slackChanels: ['x'] }), /unknown setting "slackChanels"/)
})

test('slackChannels and githubRepos are required and validated', () => {
  assert.throws(() => parseConfig({ githubRepos: ['acme/app'] }, {}), /slackChannels/)
  assert.throws(() => parse({ githubRepos: ['not-a-repo'] }), /owner\/repo/)
  assert.throws(() => parse({ slackChannels: ['bad name'] }), /channel name/)
})

test('requestMessage must be one line and contain {url}', () => {
  assert.throws(() => parse({ requestMessage: 'please review' }), /\{url\}/)
  assert.throws(() => parse({ requestMessage: 'a {url}\nb' }), /single line/)
  assert.equal(parse({ requestMessage: 'Look: {title} {url}' }).requestMessage, 'Look: {title} {url}')
})

test('reviewReplyText must be one line', () => {
  assert.throws(() => parse({ reviewReplyText: 'a\nb' }), /single line/)
})

test('slackWorkspace accepts a bare name or a full host and rejects junk', () => {
  assert.equal(parse({ slackWorkspace: 'acme' }).slackWorkspace, 'acme')
  assert.equal(parse({ slackWorkspace: 'https://acme.slack.com/' }).slackWorkspace, 'acme')
  assert.throws(() => parse({ slackWorkspace: 'a b' }), /slackWorkspace/)
})

test('repoPaths keys must be owner/repo and values non-empty paths', () => {
  assert.throws(() => parse({ repoPaths: { app: '/x' } }), /repoPaths/)
  assert.throws(() => parse({ repoPaths: { 'acme/app': '' } }), /repoPaths/)
  assert.equal(parse({ repoPaths: { 'acme/app': '/x/app' } }).repoPaths['acme/app'], '/x/app')
})

test('models need a default that is one of the efforts', () => {
  const m = { harness: 'claude', id: 'm', name: 'M', efforts: ['low', 'high'], def: 'high' }
  assert.equal(parse({ models: [m] }).models?.length, 1)
  assert.throws(() => parse({ models: [{ ...m, def: 'max' }] }), /models/)
  assert.throws(() => parse({ models: [{ ...m, harness: 'gemini' }] }), /models/)
})

test('numeric settings enforce minimums and env overrides win', () => {
  assert.throws(() => parse({ scanIntervalSeconds: 5 }), /at least 60/)
  assert.equal(parse({}, { REVIEW_QUEUE_INTERVAL: '120' }).scanIntervalSeconds, 120)
  assert.deepEqual(parse({}, { REVIEW_QUEUE_CHANNELS: 'a, b' }).slackChannels, ['a', 'b'])
})

test('approveReplyText must be one line', () => {
  assert.equal(parse().approveReplyText, 'Approved #{number}')
  assert.throws(() => parse({ approveReplyText: 'a\nb' }), /single line/)
})
