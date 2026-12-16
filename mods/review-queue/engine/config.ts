import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface Config {
  slackChannels: string[]
  githubRepos: string[]
  scanIntervalSeconds: number
  mergedWithinDays: number
  approveEmoji: string
  model: string
}

const DEFAULTS: Config = {
  slackChannels: [],
  githubRepos: [],
  scanIntervalSeconds: 300,
  mergedWithinDays: 7,
  approveEmoji: 'github-approve',
  model: 'claude-haiku-5-5',
}

const FILE = join(process.env.REVIEW_QUEUE_DATA ?? join(homedir(), '.config', 'herdr-app', 'data', 'review-queue'), 'config.json')

function fail(message: string): never {
  throw new Error(`config.json: ${message}`)
}

function load(): Config {
  let raw: Record<string, unknown> = {}
  try {
    raw = JSON.parse(readFileSync(FILE, 'utf8')) as Record<string, unknown>
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') fail(e instanceof Error ? e.message : String(e))
  }
  for (const key of Object.keys(raw)) if (!(key in DEFAULTS)) fail(`unknown setting "${key}"`)

  const str = (key: keyof Config, env: string): string => {
    const v = process.env[env] ?? raw[key] ?? DEFAULTS[key]
    if (typeof v !== 'string' || v.trim() === '') fail(`"${key}" must be a non-empty string`)
    return v.trim()
  }
  const num = (key: keyof Config, env: string, min: number): number => {
    const v = process.env[env] !== undefined ? Number(process.env[env]) : (raw[key] ?? DEFAULTS[key])
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min) fail(`"${key}" must be a number of at least ${min}`)
    return v
  }

  const list = (key: 'slackChannels' | 'githubRepos', env: string): string[] => {
    const fromEnv = process.env[env]?.split(',')
    const v = fromEnv ?? raw[key] ?? DEFAULTS[key]
    if (!Array.isArray(v) || v.length === 0 || v.some((x) => typeof x !== 'string' || x.trim() === '')) {
      fail(`set "${key}" in ${FILE}, for example ${key === 'slackChannels' ? '["team-reviews"]' : '["owner/repo"]'}`)
    }
    return [...new Set((v as string[]).map((x) => x.trim()))]
  }

  const slackChannels = list('slackChannels', 'REVIEW_QUEUE_CHANNELS').map((c) => c.replace(/^#/, ''))
  for (const c of slackChannels) if (!/^[\w.-]+$/.test(c)) fail(`"slackChannels" entry "${c}" must be a channel name such as team-reviews`)
  const githubRepos = list('githubRepos', 'REVIEW_QUEUE_REPOS')
  for (const r of githubRepos) if (!/^[\w.-]+\/[\w.-]+$/.test(r)) fail(`"githubRepos" entry "${r}" must look like owner/repo`)
  const approveEmoji = str('approveEmoji', 'REVIEW_QUEUE_APPROVE_EMOJI').replace(/^:|:$/g, '')

  return {
    slackChannels: [...new Set(slackChannels)],
    githubRepos,
    scanIntervalSeconds: num('scanIntervalSeconds', 'REVIEW_QUEUE_INTERVAL', 60),
    mergedWithinDays: num('mergedWithinDays', 'REVIEW_QUEUE_MERGED_DAYS', 1),
    approveEmoji,
    model: str('model', 'REVIEW_QUEUE_MODEL'),
  }
}

export const config: Config = (() => {
  try {
    return load()
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e))
    process.exit(1)
  }
})()
