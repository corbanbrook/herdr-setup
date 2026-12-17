import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface ModelOption {
  harness: 'claude' | 'codex'
  id: string
  name: string
  efforts: string[]
  def: string
}

export interface Config {
  slackChannels: string[]
  githubRepos: string[]
  scanIntervalSeconds: number
  refreshIntervalSeconds: number
  mergedWithinDays: number
  approveEmoji: string
  model: string
  reposDir: string
  repoPaths: Record<string, string>
  worktreesDir: string
  ghPath: string
  claudePath: string
  herdrPath: string
  fixTools: string[] | null
  extraReviewInstructions: string
  extraFixInstructions: string
  models: ModelOption[] | null
  slackReplyOnReview: boolean
  reviewReplyText: string
  approveReplyText: string
  requestChannel: string
  requestMessage: string
  slackWorkspace: string
}

const DEFAULTS: Config = {
  slackChannels: [],
  githubRepos: [],
  scanIntervalSeconds: 300,
  refreshIntervalSeconds: 60,
  mergedWithinDays: 7,
  approveEmoji: 'github-approve',
  model: 'claude-haiku-5-5',
  reposDir: '~/Projects',
  repoPaths: {},
  worktreesDir: '~/.herdr/worktrees',
  ghPath: '',
  claudePath: '',
  herdrPath: '',
  fixTools: null,
  extraReviewInstructions: '',
  extraFixInstructions: '',
  models: null,
  slackReplyOnReview: true,
  reviewReplyText: 'Added review comments:',
  approveReplyText: 'Approved #{number}',
  requestChannel: '',
  requestMessage: 'Please review: `{title}` {url}',
  slackWorkspace: '',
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
  return parseConfig(raw)
}

export function parseConfig(raw: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env): Config {
  for (const key of Object.keys(raw)) if (!(key in DEFAULTS)) fail(`unknown setting "${key}"`)

  const str = (key: keyof Config, envName: string): string => {
    const v = env[envName] ?? raw[key] ?? DEFAULTS[key]
    if (typeof v !== 'string' || v.trim() === '') fail(`"${key}" must be a non-empty string`)
    return v.trim()
  }
  const num = (key: keyof Config, envName: string, min: number): number => {
    const v = env[envName] !== undefined ? Number(env[envName]) : (raw[key] ?? DEFAULTS[key])
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min) fail(`"${key}" must be a number of at least ${min}`)
    return v
  }

  const list = (key: 'slackChannels' | 'githubRepos', envName: string): string[] => {
    const fromEnv = env[envName]?.split(',')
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

  const expand = (p: string): string => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p)
  const path = (key: 'reposDir' | 'worktreesDir'): string => {
    const v = raw[key] ?? DEFAULTS[key]
    if (typeof v !== 'string' || v.trim() === '') fail(`"${key}" must be a folder path`)
    return expand(v.trim())
  }
  const optStr = (key: 'ghPath' | 'claudePath' | 'herdrPath' | 'extraReviewInstructions' | 'extraFixInstructions'): string => {
    const v = raw[key] ?? DEFAULTS[key]
    if (typeof v !== 'string') fail(`"${key}" must be a string`)
    return key.endsWith('Path') ? expand(v.trim()) : v.trim()
  }
  const repoPaths: Record<string, string> = {}
  const rp = raw.repoPaths ?? {}
  if (typeof rp !== 'object' || rp === null || Array.isArray(rp)) fail('"repoPaths" must be an object of "owner/repo": "/path"')
  for (const [k, v] of Object.entries(rp as Record<string, unknown>)) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(k) || typeof v !== 'string' || v.trim() === '') fail('"repoPaths" must map "owner/repo" to a folder path')
    repoPaths[k] = expand(String(v).trim())
  }
  const fixToolsRaw = raw.fixTools ?? null
  if (fixToolsRaw !== null && (!Array.isArray(fixToolsRaw) || fixToolsRaw.some((x) => typeof x !== 'string' || x.trim() === ''))) fail('"fixTools" must be a list of Claude tool names such as "Bash(git:*)"')
  const modelsRaw = raw.models ?? null
  if (modelsRaw !== null) {
    const ok = (m: unknown): m is ModelOption => {
      const o = m as Partial<ModelOption>
      return !!o && (o.harness === 'claude' || o.harness === 'codex') && typeof o.id === 'string' && !!o.id && typeof o.name === 'string' && Array.isArray(o.efforts) && o.efforts.length > 0 && o.efforts.every((e) => typeof e === 'string') && typeof o.def === 'string' && o.efforts.includes(o.def)
    }
    if (!Array.isArray(modelsRaw) || modelsRaw.length === 0 || !modelsRaw.every(ok)) fail('"models" must be a list of {harness: "claude"|"codex", id, name, efforts: [...], def} where def is one of efforts')
  }
  const bool = (key: 'slackReplyOnReview'): boolean => {
    const v = raw[key] ?? DEFAULTS[key]
    if (typeof v !== 'boolean') fail(`"${key}" must be true or false`)
    return v
  }
  const requestMessage = str('requestMessage', 'REVIEW_QUEUE_REQUEST_MESSAGE')
  if (/[\r\n]/.test(requestMessage) || !requestMessage.includes('{url}')) fail('"requestMessage" must be a single line that contains {url}, and may contain {title}')
  const requestChannel = (typeof raw.requestChannel === 'string' ? raw.requestChannel : '').trim().replace(/^#/, '')
  if (requestChannel !== '' && !/^[\w.-]+$/.test(requestChannel)) fail('"requestChannel" must be a channel name such as team-reviews')
  const slackWorkspace = (typeof raw.slackWorkspace === 'string' ? raw.slackWorkspace : '').trim().replace(/^https?:\/\//, '').replace(/\.slack\.com.*$/, '')
  if (slackWorkspace !== '' && !/^[a-z0-9-]+$/i.test(slackWorkspace)) fail('"slackWorkspace" must be your workspace name, such as acme for acme.slack.com')
  const replyText = str('reviewReplyText', 'REVIEW_QUEUE_REPLY_TEXT')
  if (/[\r\n]/.test(replyText)) fail('"reviewReplyText" must be a single line')
  const approveText = str('approveReplyText', 'REVIEW_QUEUE_APPROVE_TEXT')
  if (/[\r\n]/.test(approveText)) fail('"approveReplyText" must be a single line')

  return {
    slackChannels: [...new Set(slackChannels)],
    githubRepos,
    scanIntervalSeconds: num('scanIntervalSeconds', 'REVIEW_QUEUE_INTERVAL', 60),
    mergedWithinDays: num('mergedWithinDays', 'REVIEW_QUEUE_MERGED_DAYS', 1),
    approveEmoji,
    model: str('model', 'REVIEW_QUEUE_MODEL'),
    refreshIntervalSeconds: num('refreshIntervalSeconds', 'REVIEW_QUEUE_REFRESH', 15),
    reposDir: path('reposDir'),
    repoPaths,
    worktreesDir: path('worktreesDir'),
    ghPath: optStr('ghPath'),
    claudePath: optStr('claudePath'),
    herdrPath: optStr('herdrPath'),
    fixTools: fixToolsRaw as string[] | null,
    extraReviewInstructions: optStr('extraReviewInstructions'),
    extraFixInstructions: optStr('extraFixInstructions'),
    models: modelsRaw as ModelOption[] | null,
    slackReplyOnReview: bool('slackReplyOnReview'),
    reviewReplyText: replyText,
    approveReplyText: approveText,
    requestChannel: requestChannel || slackChannels[0] || '',
    requestMessage,
    slackWorkspace,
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
