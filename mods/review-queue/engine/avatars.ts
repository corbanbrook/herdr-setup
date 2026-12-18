import { existsSync, mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { logError } from './log.ts'

const HOME = join(homedir(), '.config', 'herdr-app')
const DIR = join(process.env.REVIEW_QUEUE_DATA ?? join(HOME, 'data', 'review-queue'), 'avatars')
const MAX_AGE_MS = 7 * 86_400_000
const MAX_BYTES = 1_000_000
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/

const fileOf = (login: string): string => join(DIR, `${login.toLowerCase()}.png`)

/** Path of a cached avatar relative to the herdr-app home, or '' when there is none. */
export function avatarPath(login: string): string {
  if (!LOGIN.test(login) || !existsSync(fileOf(login))) return ''
  const rel = join('data', 'review-queue', 'avatars', `${login.toLowerCase()}.png`)
  return process.env.REVIEW_QUEUE_DATA ? '' : rel
}

async function download(login: string): Promise<void> {
  const res = await fetch(`https://github.com/${login}.png?size=96`, { signal: AbortSignal.timeout(8000) })
  if (!res.ok || !(res.headers.get('content-type') ?? '').startsWith('image/')) throw new Error(`no avatar for ${login} (${res.status})`)
  const bytes = Buffer.from(await res.arrayBuffer())
  if (bytes.length === 0 || bytes.length > MAX_BYTES) throw new Error(`unexpected avatar size for ${login}`)
  const file = fileOf(login)
  writeFileSync(`${file}.tmp`, bytes)
  renameSync(`${file}.tmp`, file)
}

export async function ensureAvatars(logins: Iterable<string>): Promise<void> {
  if (process.env.REVIEW_QUEUE_DRY_RUN === '1') return
  mkdirSync(DIR, { recursive: true })
  const stale = [...new Set(logins)].filter((l) => LOGIN.test(l) && (!existsSync(fileOf(l)) || Date.now() - statSync(fileOf(l)).mtimeMs > MAX_AGE_MS))
  await Promise.all(stale.map((l) => download(l).catch((e) => logError('avatar', e))))
}
