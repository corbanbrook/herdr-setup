import type { Checks, PrInfo, Status, TrackedRequest } from './types.ts'

export interface Row {
  req: TrackedRequest
  info?: PrInfo
}

export const DONE: Status[] = ['merged', 'closed']

export const BADGE: Record<Status, { color: string; label: string; bold?: boolean }> = {
  approved: { color: '#5fd75f', label: '✓ approved', bold: true },
  ready: { color: '#5f87ff', label: '● ready' },
  draft: { color: '#808080', label: '○ draft' },
  queued: { color: '#ffd700', label: '◆ queued' },
  failed: { color: '#ff5f5f', label: '✗ failed' },
  merged: { color: '#af87ff', label: '✓ merged' },
  closed: { color: '#808080', label: '✕ closed' },
  unknown: { color: '#d7af00', label: '? n/a' },
}

export const CHECK: Record<Checks, { color: string; glyph: string }> = {
  pass: { color: '#5fd75f', glyph: '✓' },
  running: { color: '#d7af00', glyph: '…' },
  fail: { color: '#ff5f5f', glyph: '✗' },
  none: { color: '#808080', glyph: '–' },
}

export const rowStatus = (r: Row): Status => r.info?.status ?? 'unknown'

export const sortRows = (rows: Row[]): Row[] => [...rows].sort((a, b) => Number(b.req.slackTs) - Number(a.req.slackTs))

export function rel(secs: number): string {
  if (!Number.isFinite(secs)) return ''
  if (secs < 3600) return `${Math.max(1, Math.round(secs / 60))}m`
  if (secs < 86400) return `${Math.round(secs / 3600)}h`
  return `${Math.round(secs / 86400)}d`
}

export const age = (slackTs: string): string => rel(Date.now() / 1000 - Number(slackTs))

export const ago = (iso?: string): string => (iso ? rel((Date.now() - Date.parse(iso)) / 1000) : '')

export const prUrl = (r: Row): string => r.info?.url ?? `https://github.com/${r.req.owner}/${r.req.repo}/pull/${r.req.number}`
