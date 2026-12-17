import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.REVIEW_QUEUE_DATA = mkdtempSync(join(tmpdir(), 'review-queue-test-'))
process.env.REVIEW_QUEUE_CHANNELS = 'team-reviews'
process.env.REVIEW_QUEUE_REPOS = 'acme/app'
process.env.REVIEW_QUEUE_DRY_RUN = '1'
