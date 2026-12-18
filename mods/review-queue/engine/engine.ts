import { avatarPath } from './avatars.ts'
import { logError } from './log.ts'
import { acknowledgeOnSlack, approvePr } from './actions.ts'
import { config } from './config.ts'
import { DONE, prUrl, rowStatus, sortRows, type Row } from './format.ts'
import { fetchMine, fetchStatuses, viewer } from './github.ts'
import { scanSlack } from './slack.ts'
import { loadState, saveState } from './state.ts'
import { keyOf, type PrInfo, type State } from './types.ts'

const FIRST_LOOKBACK_MS = 2 * 86_400_000
const OVERLAP_MS = 30 * 60_000
const KEEP_DONE_MS = 24 * 3_600_000

export const SCAN_EVERY_MS = config.scanIntervalSeconds * 1000

export const state: State = loadState()
for (const req of Object.values(state.requests)) req.channel ??= config.slackChannels[0] ?? ''

export const infos = new Map<string, PrInfo>()
export const store = {
  me: { login: '', name: '' },
  mine: [] as Row[],
  scanning: false,
  error: undefined as string | undefined,
}
export const hooks = { onChange: () => {} }

export const lastScanAt = (): number => (state.lastScan ? Date.parse(state.lastScan) : 0)
export const scanIsStale = (): boolean => Date.now() - lastScanAt() > SCAN_EVERY_MS - 5_000

export async function loadMe(): Promise<void> {
  store.me = await viewer()
}

export async function scan(): Promise<void> {
  if (store.scanning) return
  store.scanning = true
  store.error = undefined
  hooks.onChange()
  try {
    const since = state.lastScan ? new Date(Date.parse(state.lastScan) - OVERLAP_MS) : new Date(Date.now() - FIRST_LOOKBACK_MS)
    const started = new Date().toISOString()
    const found = await scanSlack(since.toISOString())
    state.channelIds = { ...state.channelIds, ...found.channels }
    for (const r of found.requests) {
      const k = keyOf(r)
      state.requests[k] = { ...r, ...state.requests[k], text: r.text, requester: r.requester, firstSeen: state.requests[k]?.firstSeen ?? started }
    }
    state.lastScan = started
    await refreshStatuses()
  } catch (e) {
    logError('slack scan', e)
    store.error = e instanceof Error ? e.message.split('\n')[0] : String(e)
  } finally {
    store.scanning = false
    saveState(state)
    hooks.onChange()
  }
}

export async function refreshStatuses(): Promise<void> {
  const reqs = Object.values(state.requests).filter((r) => !r.hidden)
  if (reqs.length > 0) {
    const fresh = await fetchStatuses(reqs)
    for (const [k, info] of fresh) {
      infos.set(k, info)
      const req = state.requests[k]
      if (!req) continue
      const done = info.status === 'merged' || info.status === 'closed'
      if (!done) req.seenOpen = true
      req.terminalAt = done ? (req.terminalAt ?? new Date().toISOString()) : undefined
      req.hidden = done && !req.seenOpen
    }
  }
  for (const [k, req] of Object.entries(state.requests)) {
    if (req.terminalAt && Date.now() - Date.parse(req.terminalAt) > KEEP_DONE_MS) {
      delete state.requests[k]
      infos.delete(k)
    }
  }
  saveState(state)
}

export async function refreshMine(): Promise<void> {
  const refs = await fetchMine()
  const fresh = await fetchStatuses(refs)
  store.mine = refs.map(
    (ref): Row => ({
      req: {
        owner: ref.owner,
        repo: ref.repo,
        number: ref.number,
        requester: store.me.name,
        slackTs: String(Date.parse(ref.createdAt) / 1000),
        channel: '',
        text: '',
        firstSeen: ref.createdAt,
      },
      info: fresh.get(keyOf(ref)) ?? store.mine.find((r) => keyOf(r.req) === keyOf(ref))?.info,
    }),
  )
}

export const allRows = (): Row[] =>
  sortRows(
    Object.entries(state.requests)
      .filter(([, req]) => !req.hidden)
      .map(([k, req]) => ({ req, info: infos.get(k) })),
  )

export const isMine = (r: Row): boolean =>
  r.info?.authorLogin ? r.info.authorLogin === store.me.login : store.me.name !== '' && r.req.requester === store.me.name

export const othersRows = (): Row[] => allRows().filter((r) => !isMine(r))
export const mineRows = (): Row[] => sortRows(store.mine)

export interface ApproveResult {
  github: boolean
  slack: boolean
  error?: string
}

export async function approveRow(row: Row, say: (text: string, ok?: boolean) => void = () => {}, message?: string): Promise<ApproveResult> {
  const { req, info } = row
  const label = `${req.owner}/${req.repo}#${req.number}`
  say(`Approving ${label} on GitHub…`)
  try {
    await approvePr(req.owner, req.repo, req.number)
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e)
    say(`GitHub approval failed for ${label}: ${error}`, false)
    return { github: false, slack: false, error }
  }
  if (info) infos.set(keyOf(req), { ...info, status: 'approved' })
  say(`Approved ${label} on GitHub. Updating the Slack thread…`)
  let result: ApproveResult = { github: true, slack: true }
  try {
    await acknowledgeOnSlack(req.channel, req.threadTs ?? req.slackTs, `https://github.com/${req.owner}/${req.repo}/pull/${req.number}`, message || config.approveReplyText.replaceAll('{number}', String(req.number)))
    say(`Approved ${label} on GitHub and updated the Slack thread`)
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e)
    say(`Approved ${label} on GitHub, but the Slack thread was not updated: ${error}`, false)
    result = { github: true, slack: false, error }
  }
  if (process.env.REVIEW_QUEUE_DRY_RUN !== '1') {
    req.approvedAt = new Date().toISOString()
    saveState(state)
  }
  return result
}

export interface RowDto {
  key: string
  label: string
  owner: string
  repo: string
  number: number
  status: string
  checks: string
  unresolved: number
  threads: number
  changedFiles: number
  additions: number
  deletions: number
  baseRef: string
  headRef: string
  createdAt: string
  commitCount: number
  title: string
  author: string
  authorLogin: string
  avatar: string
  url: string
  openedAt: number
  updatedAt: string
  mergedAt: string
  channel: string
  slackTs: string
  slackUrl: string
  resolved: boolean
  done: boolean
}

const primary = config.githubRepos[0]

export function slackLink(channel: string, channelId: string, ts: string): string {
  const digits = ts.replace('.', '')
  if (!/^\d{10,}$/.test(digits) || !/^[A-Z0-9]{6,}$/.test(channelId)) return ''
  const ws = config.slackWorkspace
  return ws ? `https://${ws}.slack.com/archives/${channelId}/p${digits}` : `https://slack.com/app_redirect?channel=${channelId}&message_ts=${ts}`
}

function slackUrlOf(r: Row): string {
  const req = r.req.channel ? r.req : Object.values(state.requests).find((x) => keyOf(x) === keyOf(r.req))
  if (!req?.channel || !req.slackTs) return ''
  return slackLink(req.channel, req.channelId ?? state.channelIds?.[req.channel] ?? '', req.slackTs)
}

export function toDto(r: Row): RowDto {
  return {
    avatar: avatarPath(r.info?.authorLogin ?? ''),
    authorLogin: r.info?.authorLogin ?? '',
    key: keyOf(r.req),
    label: `${r.req.owner}/${r.req.repo}` === primary ? `#${r.req.number}` : `${r.req.repo}#${r.req.number}`,
    owner: r.req.owner,
    repo: r.req.repo,
    number: r.req.number,
    status: rowStatus(r),
    checks: r.info?.checks ?? 'none',
    unresolved: r.info?.unresolved ?? 0,
    threads: r.info?.threads ?? 0,
    changedFiles: r.info?.changedFiles ?? 0,
    additions: r.info?.additions ?? 0,
    deletions: r.info?.deletions ?? 0,
    baseRef: r.info?.baseRef ?? '',
    headRef: r.info?.headRef ?? '',
    createdAt: r.info?.createdAt ?? '',
    commitCount: r.info?.commitCount ?? 0,
    title: r.info?.title ?? '',
    author: r.info?.author ?? r.req.requester,
    url: prUrl(r),
    openedAt: Number(r.req.slackTs),
    updatedAt: r.info?.updatedAt ?? '',
    mergedAt: r.info?.mergedAt ?? '',
    channel: r.req.channel,
    slackTs: r.req.slackTs,
    slackUrl: slackUrlOf(r),
    resolved: r.info !== undefined,
    done: DONE.includes(rowStatus(r)),
  }
}

export interface Snapshot {
  generatedAt: string
  lastScan?: string
  me: { login: string; name: string }
  channels: string[]
  repos: string[]
  approveEmoji: string
  settings: Record<string, unknown>
  others: RowDto[]
  mine: RowDto[]
  error?: string
}

export function snapshot(): Snapshot {
  return {
    generatedAt: new Date().toISOString(),
    lastScan: state.lastScan,
    me: store.me,
    channels: config.slackChannels,
    repos: config.githubRepos,
    approveEmoji: config.approveEmoji,
    settings: {
      reposDir: config.reposDir,
      repoPaths: config.repoPaths,
      worktreesDir: config.worktreesDir,
      ghPath: config.ghPath,
      herdrPath: config.herdrPath,
      fixTools: config.fixTools,
      extraReviewInstructions: config.extraReviewInstructions,
      extraFixInstructions: config.extraFixInstructions,
      models: config.models,
      slackReplyOnReview: config.slackReplyOnReview,
      requestChannel: config.requestChannel,
      requestMessage: config.requestMessage,
      scanIntervalSeconds: config.scanIntervalSeconds,
      refreshIntervalSeconds: config.refreshIntervalSeconds,
    },
    others: othersRows().map(toDto),
    mine: mineRows().map(toDto),
    error: store.error,
  }
}
