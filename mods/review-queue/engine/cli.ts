import { ensureAvatars } from './avatars.ts'
import { logError } from './log.ts'
import { renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { approveRow, loadMe, refreshMine, refreshStatuses, scan, scanIsStale, snapshot, state, store } from './engine.ts'
import { mergePr, postOnSlack, replyOnSlack } from './actions.ts'
import { config } from './config.ts'
import { fetchStatuses } from './github.ts'
import { keyOf } from './types.ts'

const [cmd, arg, ...flags] = process.argv.slice(2)

async function refresh(forceSlack: boolean, noScan: boolean): Promise<void> {
  await loadMe()
  let scanned = false
  if (!noScan && (forceSlack || scanIsStale())) {
    await scan()
    scanned = true
  }
  const tasks = [refreshMine()]
  if (!scanned || store.error) tasks.push(refreshStatuses())
  const results = await Promise.allSettled(tasks)
  const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')
  if (failed && !store.error) store.error = failed.reason instanceof Error ? failed.reason.message.split('\n')[0] : String(failed.reason)
  const first = snapshot()
  await ensureAvatars([...first.others, ...first.mine].map((r) => r.authorLogin))
  const out = `${JSON.stringify(snapshot())}\n`
  try {
    const file = join(process.env.REVIEW_QUEUE_DATA ?? join(homedir(), '.config', 'herdr-app', 'data', 'review-queue'), 'snapshot.json')
    writeFileSync(`${file}.tmp`, out)
    renameSync(`${file}.tmp`, file)
  } catch (e) {
    logError('write snapshot', e)
  }
  process.stdout.write(out)
}

async function approve(key: string, custom = ''): Promise<void> {
  const req = Object.values(state.requests).find((r) => keyOf(r) === key)
  if (!req) {
    process.stdout.write(`${JSON.stringify({ github: false, slack: false, error: `${key} is not a tracked review request` })}\n`)
    process.exit(1)
  }
  const message = custom.replace(/\s+/g, ' ').trim()
  if (custom && (!message || message.length > 2000)) {
    process.stdout.write(`${JSON.stringify({ github: false, slack: false, error: 'the message must be 1-2000 characters' })}\n`)
    process.exit(1)
  }
  const result = await approveRow({ req }, undefined, message || undefined)
  process.stdout.write(`${JSON.stringify(result)}\n`)
  process.exit(result.github ? 0 : 1)
}

async function reply(key: string, url: string): Promise<void> {
  const req = Object.values(state.requests).find((r) => keyOf(r) === key)
  const fail = (error: string): never => {
    process.stdout.write(`${JSON.stringify({ slack: false, error })}\n`)
    process.exit(1)
  }
  if (!req || !req.channel || !req.slackTs) return fail(`${key} has no tracked Slack request`)
  if (!url.startsWith(`https://github.com/${req.owner}/${req.repo}/pull/${req.number}#pullrequestreview-`) || /\s/.test(url)) return fail('not a review link for this PR')
  try {
    await replyOnSlack(req.channel, req.threadTs ?? req.slackTs, `https://github.com/${req.owner}/${req.repo}/pull/${req.number}`, `${config.reviewReplyText} ${url}`)
  } catch (e) {
    return fail(e instanceof Error ? e.message.split('\n')[0] : String(e))
  }
  process.stdout.write(`${JSON.stringify({ slack: true })}\n`)
}

async function merge(key: string): Promise<void> {
  const m = /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(key)
  const out = (o: object, code = 0): never => {
    process.stdout.write(`${JSON.stringify(o)}\n`)
    process.exit(code)
  }
  if (!m) return out({ merged: false, error: 'bad PR reference' }, 1)
  try {
    out({ merged: true, note: await mergePr(m[1], m[2], Number(m[3])) })
  } catch (e) {
    out({ merged: false, error: e instanceof Error ? e.message.split('\n')[0] : String(e) }, 1)
  }
}

async function pr(key: string): Promise<void> {
  const m = /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(key)
  const out = (o: object, code = 0): never => {
    process.stdout.write(`${JSON.stringify(o)}\n`)
    process.exit(code)
  }
  if (!m) return out({ ok: false, error: 'bad PR reference' }, 1)
  const info = (await fetchStatuses([{ owner: m[1], repo: m[2], number: Number(m[3]) }])).get(key)
  if (!info) return out({ ok: false, error: 'could not read the pull request' }, 1)
  out({ ok: true, row: { ...info, done: info.status === 'merged' || info.status === 'closed', mergedAt: info.mergedAt ?? '' } })
}

async function request(key: string, title: string, url: string, custom = ''): Promise<void> {
  const fail = (error: string): never => {
    process.stdout.write(`${JSON.stringify({ slack: false, error })}\n`)
    process.exit(1)
  }
  const m = /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(key)
  if (!m) return fail('bad PR reference')
  if (url !== `https://github.com/${m[1]}/${m[2]}/pull/${m[3]}`) return fail('not the link for this PR')
  if (!config.requestChannel) return fail('no Slack channel configured')
  const clean = title.replace(/[\r\n]+/g, ' ').replace(/`/g, "'").trim().slice(0, 300)
  if (!clean) return fail('the PR has no title')
  let url2 = ''
  try {
    const text = custom.replace(/\s+/g, ' ').trim()
    if (custom && (!text.includes(url) || text.length > 2000)) return fail('the message must include the PR link and be under 2000 characters')
    url2 = await postOnSlack(config.requestChannel, text || config.requestMessage.replaceAll('{title}', clean).replaceAll('{url}', url))
  } catch (e) {
    return fail(e instanceof Error ? e.message.split('\n')[0] : String(e))
  }
  process.stdout.write(`${JSON.stringify({ slack: true, channel: config.requestChannel, url: url2 })}\n`)
}

if (cmd === 'refresh') await refresh(arg === '--slack' || flags.includes('--slack'), arg === '--no-scan' || flags.includes('--no-scan'))
else if (cmd === 'pr' && arg) await pr(arg)
else if (cmd === 'merge' && arg) await merge(arg)
else if (cmd === 'approve' && arg) await approve(arg, flags[0])
else if (cmd === 'reply' && arg && flags[0]) await reply(arg, flags[0])
else if (cmd === 'request' && arg && flags[0] && flags[1]) await request(arg, flags[0], flags[1], flags[2])
else {
  console.error('usage: cli.ts refresh [--slack] | approve <owner/repo#number> | reply <owner/repo#number> <review-url>')
  process.exit(2)
}
