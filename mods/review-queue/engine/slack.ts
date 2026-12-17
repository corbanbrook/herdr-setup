import { execFile } from 'node:child_process'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { config } from './config.ts'
import type { ReviewRequest } from './types.ts'

const run = promisify(execFile)

const CHANNELS = config.slackChannels
const DEFAULT_REPO = config.githubRepos[0] ?? ''
const MODEL = config.model

const TOOLS = [
  'mcp__claude_ai_Slack__slack_search_channels',
  'mcp__claude_ai_Slack__slack_read_channel',
  'mcp__claude_ai_Slack__slack_read_thread',
  'mcp__claude_ai_Slack__slack_read_user_profile',
]

const prompt = (sinceIso: string) => `Read-only task. Never post, react or edit anything in Slack.

Do the following for each of these Slack channels: ${CHANNELS.map((c) => `#${c}`).join(', ')}. Find the channel (slack_search_channels) and read its messages posted since ${sinceIso} (slack_read_channel). Open the thread of any message that has replies (slack_read_thread).

Collect every message, top-level or in a thread, in which someone asks for a GitHub pull request to be reviewed, looked at, approved or unblocked, or posts a PR link on its own as an implicit review request. Skip messages that only announce a merge, discuss a PR without asking for review, or are bots.

A PR is identified by a github.com/<owner>/<repo>/pull/<number> URL. If a message says "PR #123" or "#123" with no URL, use repository ${DEFAULT_REPO}.

Reply with ONLY a JSON object, no prose and no code fence, of the form {"channels": [{"name": string, "id": string}], "requests": [ ... ]}. "channels" lists every channel above with its Slack channel ID (from slack_search_channels). Each element of "requests" is:
{"owner": string, "repo": string, "number": number, "channel": string (the channel name without #), "channelId": string (that channel's Slack ID), "requester": string (the Slack display name of the poster), "slackTs": string (the exact "ts" field of the message that asks for the review, copied character for character from the Slack tool result; never computed from a permalink, a date or another message, and for a reply inside a thread it is the reply's own ts, not the thread's), "text": string (the message text, at most 140 characters)}
If nothing qualifies use an empty "requests" list.`

interface ClaudeResult {
  is_error?: boolean
  result?: string
}

export async function scanSlack(sinceIso: string): Promise<{ requests: ReviewRequest[]; channels: Record<string, string> }> {
  const args = [
    '-p',
    prompt(sinceIso),
    '--model',
    MODEL,
    '--output-format',
    'json',
    '--allowedTools',
    ...TOOLS,
    '--disable-slash-commands',
    '--no-session-persistence',
  ]
  const { stdout } = await run(config.claudePath || 'claude', args, { cwd: tmpdir(), timeout: 5 * 60_000, maxBuffer: 16 * 1024 * 1024 })
  const out = JSON.parse(stdout) as ClaudeResult
  if (out.is_error || typeof out.result !== 'string') throw new Error(`claude failed: ${out.result ?? 'no result'}`)
  const text = out.result
  const objStart = text.indexOf('{')
  const arrStart = text.indexOf('[')
  let parsed: unknown
  let channelList: unknown = []
  if (objStart >= 0 && (arrStart < 0 || objStart < arrStart)) {
    const obj = JSON.parse(text.slice(objStart, text.lastIndexOf('}') + 1)) as { channels?: unknown; requests?: unknown }
    parsed = obj.requests
    channelList = obj.channels
  } else {
    if (arrStart < 0) throw new Error(`no JSON in reply: ${text.slice(0, 200)}`)
    parsed = JSON.parse(text.slice(arrStart, text.lastIndexOf(']') + 1))
  }
  if (!Array.isArray(parsed)) throw new Error('reply was not a list of requests')
  const channels: Record<string, string> = {}
  if (Array.isArray(channelList)) {
    for (const c of channelList as { name?: unknown; id?: unknown }[]) {
      const name = String(c?.name ?? '').replace(/^#/, '')
      const id = String(c?.id ?? '')
      if (CHANNELS.includes(name) && /^[A-Z0-9]{6,}$/.test(id)) channels[name] = id
    }
  }
  const requests = parsed.flatMap((item): ReviewRequest[] => {
    const r = item as Partial<ReviewRequest>
    if (!r.owner || !r.repo || !Number.isInteger(r.number)) return []
    return [
      {
        owner: String(r.owner),
        repo: String(r.repo),
        number: Number(r.number),
        requester: String(r.requester ?? '?'),
        slackTs: String(r.slackTs ?? ''),
        channel: CHANNELS.includes(String(r.channel ?? '').replace(/^#/, '')) ? String(r.channel).replace(/^#/, '') : (CHANNELS[0] ?? ''),
        channelId: /^[A-Z0-9]{6,}$/.test(String(r.channelId ?? '')) ? String(r.channelId) : undefined,
        text: String(r.text ?? ''),
      },
    ]
  })
  return { requests, channels }
}
