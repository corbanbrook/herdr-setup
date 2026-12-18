import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { config } from './config.ts'
import { logError } from './log.ts'
import { keyOf, type Checks, type PrInfo, type Status } from './types.ts'

const run = promisify(execFile)

interface PrNode {
  number: number
  title: string
  url: string
  changedFiles: number
  additions?: number
  deletions?: number
  baseRefName?: string
  headRefName?: string
  createdAt?: string
  commitCount?: { totalCount: number }
  isDraft: boolean
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  isInMergeQueue: boolean
  updatedAt: string
  mergedAt: string | null
  reviewDecision: string | null
  author: { login: string; name?: string | null } | null
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] }
  reviewThreads: { nodes: { isResolved: boolean }[] }
}

const FIELDS = `number title url changedFiles additions deletions baseRefName headRefName createdAt commitCount: commits { totalCount } isDraft state isInMergeQueue updatedAt mergedAt reviewDecision
  author { login ... on User { name } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  reviewThreads(first: 100) { nodes { isResolved } }`

const BATCH = 8
const safe = (s: string) => /^[\w.-]+$/.test(s)

export function toStatus(pr: PrNode): { status: Status; checks: Checks } {
  const rollup = pr.commits.nodes[0]?.commit.statusCheckRollup?.state
  const checks: Checks =
    rollup === 'SUCCESS' ? 'pass' : rollup === 'FAILURE' || rollup === 'ERROR' ? 'fail' : rollup ? 'running' : 'none'
  if (pr.state === 'MERGED') return { status: 'merged', checks }
  if (pr.state === 'CLOSED') return { status: 'closed', checks }
  if (pr.isInMergeQueue) return { status: 'queued', checks }
  if (pr.isDraft) return { status: 'draft', checks }
  if (checks === 'fail') return { status: 'failed', checks }
  if (pr.reviewDecision === 'APPROVED') return { status: 'approved', checks }
  return { status: 'ready', checks }
}

export async function fetchStatuses(
  prs: { owner: string; repo: string; number: number }[],
): Promise<Map<string, PrInfo>> {
  const out = new Map<string, PrInfo>()
  const valid = prs.filter((p) => safe(p.owner) && safe(p.repo))
  const batches = new Map<string, typeof valid>()
  const counts = new Map<string, number>()
  for (const p of valid) {
    const repo = `${p.owner}/${p.repo}`
    const n = counts.get(repo) ?? 0
    counts.set(repo, n + 1)
    const k = `${repo}#${Math.floor(n / BATCH)}`
    batches.set(k, [...(batches.get(k) ?? []), p])
  }
  await Promise.all(
    [...batches.values()].map(async (group) => {
      const first = group[0]
      if (!first) return
      const body = group.map((p, i) => `p${i}: pullRequest(number: ${Number(p.number)}) { ${FIELDS} }`).join('\n')
      const query = `query { repository(owner: "${first.owner}", name: "${first.repo}") { ${body} } }`
      let data: { repository?: Record<string, PrNode | null> } | undefined
      try {
        let stdout = ''
        try {
          ;({ stdout } = await run(config.ghPath || 'gh', ['api', 'graphql', '-f', `query=${query}`], { timeout: 60_000 }))
        } catch (e) {
          stdout = (e as { stdout?: string }).stdout ?? ''
        }
        data = (JSON.parse(stdout) as { data?: typeof data }).data
      } catch (e) {
        logError('github statuses', e)
        return
      }
      group.forEach((p, i) => {
        const node = data?.repository?.[`p${i}`]
        if (!node) return
        const { status, checks } = toStatus(node)
        out.set(keyOf(p), {
          title: node.title,
          url: node.url,
          author: node.author?.name || node.author?.login || 'unknown',
          authorLogin: node.author?.login ?? '',
          status,
          checks,
          unresolved: node.reviewThreads.nodes.filter((t) => !t.isResolved).length,
          threads: node.reviewThreads.nodes.length,
          changedFiles: node.changedFiles ?? 0,
          additions: node.additions ?? 0,
          deletions: node.deletions ?? 0,
          baseRef: node.baseRefName ?? '',
          headRef: node.headRefName ?? '',
          createdAt: node.createdAt ?? '',
          commitCount: node.commitCount?.totalCount ?? 0,
          updatedAt: node.updatedAt,
          mergedAt: node.mergedAt ?? undefined,
        })
      })
    }),
  )
  return out
}

export async function viewer(): Promise<{ login: string; name: string }> {
  try {
    const { stdout } = await run(config.ghPath || 'gh', ['api', 'user', '--jq', '[.login, .name] | @tsv'], { timeout: 30_000 })
    const [login = '', name = ''] = stdout.trim().split('\t')
    return { login, name }
  } catch (e) {
    logError('github viewer', e)
    return { login: '', name: '' }
  }
}

export interface MineRef {
  owner: string
  repo: string
  number: number
  createdAt: string
}

interface SearchHit {
  number: number
  repository: { nameWithOwner: string }
  createdAt: string
  closedAt: string | null
}

const MINE_REPOS = config.githubRepos

async function searchMine(extra: string[]): Promise<SearchHit[]> {
  const { stdout } = await run(
    config.ghPath || 'gh',
    ['search', 'prs', '--author', '@me', ...MINE_REPOS.flatMap((r) => ['--repo', r]), ...extra, '--limit', '100', '--json', 'number,repository,createdAt,closedAt'],
    { timeout: 60_000 },
  )
  return JSON.parse(stdout) as SearchHit[]
}

export async function fetchMine(mergedWithinDays = config.mergedWithinDays): Promise<MineRef[]> {
  const since = Date.now() - mergedWithinDays * 86_400_000
  const day = new Date(since).toISOString().slice(0, 10)
  const [open, merged] = await Promise.all([
    searchMine(['--state', 'open']),
    searchMine(['--merged', '--merged-at', `>=${day}`]),
  ])
  const hits = [...open, ...merged.filter((h) => h.closedAt && Date.parse(h.closedAt) >= since)]
  const seen = new Set<string>()
  const out: MineRef[] = []
  for (const h of hits) {
    const [owner = '', repo = ''] = h.repository.nameWithOwner.split('/')
    const key = `${owner}/${repo}#${h.number}`
    if (!owner || !repo || seen.has(key)) continue
    seen.add(key)
    out.push({ owner, repo, number: h.number, createdAt: h.createdAt })
  }
  return out
}
