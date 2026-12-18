import assert from 'node:assert/strict'
import { test } from 'node:test'
import { toStatus } from '../github.ts'
import { keyOf } from '../types.ts'

const pr = (over: Record<string, unknown> = {}, rollup: string | null = 'SUCCESS') =>
  ({
    number: 1,
    title: 't',
    url: 'u',
    changedFiles: 3,
    additions: 10,
    deletions: 2,
    baseRefName: 'main',
    headRefName: 'feat/x',
    createdAt: '2026-01-01T00:00:00Z',
    commitCount: { totalCount: 2 },
    isDraft: false,
    state: 'OPEN',
    isInMergeQueue: false,
    updatedAt: '',
    mergedAt: null,
    reviewDecision: null,
    author: null,
    commits: { nodes: [{ commit: { statusCheckRollup: rollup ? { state: rollup } : null } }] },
    reviewThreads: { nodes: [] },
    ...over,
  }) as Parameters<typeof toStatus>[0]

test('a failing check outranks an approval', () => {
  assert.deepEqual(toStatus(pr({ reviewDecision: 'APPROVED' }, 'FAILURE')), { status: 'failed', checks: 'fail' })
})

test('merged and closed win over everything else', () => {
  assert.equal(toStatus(pr({ state: 'MERGED', isDraft: true }, 'FAILURE')).status, 'merged')
  assert.equal(toStatus(pr({ state: 'CLOSED' })).status, 'closed')
})

test('queued beats draft; draft beats approved', () => {
  assert.equal(toStatus(pr({ isInMergeQueue: true, isDraft: true })).status, 'queued')
  assert.equal(toStatus(pr({ isDraft: true, reviewDecision: 'APPROVED' })).status, 'draft')
})

test('approved only when GitHub says so; otherwise ready', () => {
  assert.equal(toStatus(pr({ reviewDecision: 'APPROVED' })).status, 'approved')
  assert.equal(toStatus(pr({ reviewDecision: 'REVIEW_REQUIRED' })).status, 'ready')
})

test('check rollup maps to pass, fail, running, none', () => {
  assert.equal(toStatus(pr({}, 'SUCCESS')).checks, 'pass')
  assert.equal(toStatus(pr({}, 'ERROR')).checks, 'fail')
  assert.equal(toStatus(pr({}, 'PENDING')).checks, 'running')
  assert.equal(toStatus(pr({}, null)).checks, 'none')
})

test('request keys are owner/repo#number', () => {
  assert.equal(keyOf({ owner: 'a', repo: 'b', number: 7 }), 'a/b#7')
})
