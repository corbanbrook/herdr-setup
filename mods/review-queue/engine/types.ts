export type Status = 'draft' | 'ready' | 'approved' | 'queued' | 'merged' | 'failed' | 'closed' | 'unknown'
export type Checks = 'pass' | 'running' | 'fail' | 'none'

export interface ReviewRequest {
  owner: string
  repo: string
  number: number
  requester: string
  slackTs: string
  channel: string
  channelId?: string
  threadTs?: string
  text: string
}

export interface PrInfo {
  title: string
  url: string
  author: string
  authorLogin: string
  status: Status
  checks: Checks
  unresolved: number
  threads: number
  changedFiles: number
  additions: number
  deletions: number
  baseRef: string
  headRef: string
  createdAt: string
  commitCount: number
  updatedAt: string
  mergedAt?: string
}

export interface TrackedRequest extends ReviewRequest {
  firstSeen: string
  terminalAt?: string
  seenOpen?: boolean
  hidden?: boolean
  approvedAt?: string
}

export interface State {
  lastScan?: string
  channelIds?: Record<string, string>
  requests: Record<string, TrackedRequest>
}

export const keyOf = (r: { owner: string; repo: string; number: number }) => `${r.owner}/${r.repo}#${r.number}`
