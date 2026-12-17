import { appendFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const FILE = join(process.env.REVIEW_QUEUE_DATA ?? join(homedir(), '.config', 'herdr-app', 'data', 'review-queue'), 'engine.log')

export function logError(where: string, error: unknown): void {
  const text = error instanceof Error ? error.message : String(error)
  try {
    mkdirSync(dirname(FILE), { recursive: true })
    appendFileSync(FILE, `${new Date().toISOString()} ${where}: ${text.split('\n')[0].slice(0, 300)}\n`)
  } catch {}
}
