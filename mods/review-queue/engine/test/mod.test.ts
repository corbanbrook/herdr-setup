import assert from 'node:assert/strict'
import { test } from 'node:test'
import { initials, mergeSnap, rel, threadsOf } from '../../lib/pure.js'

const row = (key: string, resolved: boolean, extra: Record<string, unknown> = {}) => ({ key, resolved, ...extra })

test('a refresh that could not resolve a PR keeps the last known details', () => {
  const old = { others: [row('a#1', true, { title: 'kept', openedAt: 1, channel: 'x' })], mine: [] }
  const neu = { others: [row('a#1', false, { openedAt: 2, channel: 'y' })], mine: [] }
  const merged = mergeSnap(old, neu)
  assert.equal(merged.others[0].title, 'kept')
  assert.equal(merged.others[0].openedAt, 2)
  assert.equal(merged.others[0].channel, 'y')
})

test('a resolved row always replaces the old one', () => {
  const merged = mergeSnap({ others: [row('a#1', true, { title: 'old' })], mine: [] }, { others: [row('a#1', true, { title: 'new' })], mine: [] })
  assert.equal(merged.others[0].title, 'new')
})

test('the first snapshot is used as is', () => {
  const neu = { others: [], mine: [] }
  assert.equal(mergeSnap(null, neu), neu)
})

test('thread counts report resolved over total', () => {
  assert.equal(threadsOf({ threads: 4, unresolved: 1 }).text, '3/4')
  assert.equal(threadsOf({}).total, 0)
})

test('initials and ages', () => {
  assert.equal(initials('Ada Lovelace'), 'AL')
  assert.equal(initials(''), '?')
  assert.equal(rel(90), '2m')
})
