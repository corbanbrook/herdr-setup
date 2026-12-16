import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { State } from './types.ts'

const FILE = join(process.env.REVIEW_QUEUE_DATA ?? join(homedir(), '.config', 'herdr-app', 'data', 'review-queue'), 'state.json')

export function loadState(): State {
  try {
    return JSON.parse(readFileSync(FILE, 'utf8')) as State
  } catch {
    return { requests: {} }
  }
}

export function saveState(state: State): void {
  mkdirSync(dirname(FILE), { recursive: true })
  const tmp = `${FILE}.tmp`
  writeFileSync(tmp, JSON.stringify(state, null, 2))
  renameSync(tmp, FILE)
}
