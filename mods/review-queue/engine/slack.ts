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

Reply with ONLY a JSON array, no prose and no code fence. Each element:
{"owner": string, "repo": string, "number": number, "channel": string (the channel name without #), "requester": string (the Slack display name of the poster), "slackTs": string (the message ts), "text": string (the message text, at most 140 characters)}
If nothing qualifies reply with [].`

interface ClaudeResult {
  is_error?: boolean
  result?: string
}

export async function scanSlack(sinceIso: string): Promise<ReviewRequest[]> {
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
  const start = out.result.indexOf('[')
  const end = out.result.lastIndexOf(']')
  if (start < 0 || end < start) throw new Error(`no JSON array in reply: ${out.result.slice(0, 200)}`)
  const parsed: unknown = JSON.parse(out.result.slice(start, end + 1))
  if (!Array.isArray(parsed)) throw new Error('reply was not an array')
  return parsed.flatMap((item): ReviewRequest[] => {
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
        text: String(r.text ?? ''),
      },
    ]
  })
}
