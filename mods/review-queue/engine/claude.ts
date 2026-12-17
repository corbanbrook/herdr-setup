import { execFile } from 'node:child_process'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { config } from './config.ts'
import { logError } from './log.ts'

const run = promisify(execFile)

export const DRY = process.env.REVIEW_QUEUE_DRY_RUN === '1'
export const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

const SLACK = 'mcp__claude_ai_Slack__'
export const slackTools = (...names: string[]) => names.map((n) => `${SLACK}${n}`)

export async function askClaude(where: string, prompt: string, tools: string[], timeout = 3 * 60_000, maxBuffer = 8 * 1024 * 1024): Promise<string> {
  try {
    const { stdout } = await run(
      config.claudePath || 'claude',
      ['-p', prompt, '--model', config.model, '--output-format', 'json', '--allowedTools', ...tools, '--disable-slash-commands', '--no-session-persistence'],
      { cwd: tmpdir(), timeout, maxBuffer },
    )
    const out = JSON.parse(stdout) as { is_error?: boolean; result?: string }
    if (out.is_error || typeof out.result !== 'string') throw new Error(`claude failed: ${out.result ?? 'no result'}`)
    return out.result.trim()
  } catch (e) {
    logError(where, e)
    throw e
  }
}

export async function askClaudeOk(where: string, prompt: string, tools: string[]): Promise<string> {
  const reply = await askClaude(where, prompt, tools)
  if (!reply.startsWith('OK')) {
    const error = new Error(reply.replace(/^ERROR:\s*/, '').slice(0, 120) || 'no reply')
    logError(where, error)
    throw error
  }
  return reply
}

export const SAFE_NAME = /^[\w.-]+$/
export const SLACK_TS = /^\d+\.\d+$/

export function checkSlackTarget(channel: string, slackTs?: string): void {
  if (slackTs !== undefined && !SLACK_TS.test(slackTs)) throw new Error('no Slack message timestamp')
  if (!SAFE_NAME.test(channel)) throw new Error('bad Slack channel')
}
