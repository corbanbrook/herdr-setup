# herdr setup

My custom [herdr](https://herdr.dev) mods. Each mod folder is self-contained, so you can take one without the other.

| Mod | What it is |
|---|---|
| [`review-queue`](#review-queue) | A sidebar that tracks pull requests waiting for your review, with one-click AI reviews and AI fixes for review comments |
| [`daily-spend`](#daily-spend) | A header chip showing today's AI spend, colored green to red, with a per-model breakdown |

## Installing a mod

Clone this repo, then ask your herdr agent to add the mod from the clone, for example:

> Add the review-queue mod from ~/code/herdr-setup/mods/review-queue

It copies the folder into `~/.config/herdr-app/mods/` and runs `herdr-app check`. Both mods are block mods, so each needs a block in your layout (snippets below).

---

## review-queue

A sidebar list of the pull requests people have asked you to review, plus your own open PRs. It pulls review requests from Slack, reads PR status from GitHub, and lets you start an AI reviewer or an AI fixer on any PR in its own git worktree.

![PR details](docs/screenshots/review-queue-details.png)

### What it does

- **Team tab:** PRs people asked you to review in your Slack channels, with author, age, check status and how many review threads are resolved.
- **Me tab:** your own open and recently merged PRs.
- **Statuses** follow GitHub's colors (open green, draft grey, merged purple, closed red). Approved and failing checks show as extra markers on an open PR. Author photos are fetched from GitHub and cached under the data directory.
- **Merge:** on your own approved PR the details dialog shows a Merge button. It asks for confirmation, then merges with the repo's allowed method (squash, merge or rebase) and refetches just that PR.
- **Filter:** the filter button toggles merged and draft PRs. The sidebar shows merged PRs from the last 24 hours; the expanded view uses `mergedWithinDays`.
- **Details dialog:** click any PR for its facts, a link to GitHub, and a **History** of every AI review, fix, approval and review request you've run on it.
- **Review:** starts an AI reviewer on the PR. It reviews the code, then posts one GitHub review with inline, resolvable comments (no nitpicks). When that review appears, the mod replies in the Slack thread of the original request with "Added review comments: <link>".
- **Fix** (your own PRs with unresolved threads): starts an agent that works through each unresolved review thread. It first decides whether the comment is valid, since it may be a nitpick, out of scope, or already discussed. If valid it fixes it, commits, and pushes to the PR branch. It then replies on the thread with the commit and a short description, or with the reason it didn't fix it, and resolves the thread.
- **Request review** (your own PRs): posts a message in your Slack channel asking for a review, like ``Please review: `<pr title>` <pr link>``. A dialog shows the message first and lets you edit it (one line, must keep the PR link); the post runs in the background.
- **Approve:** approves the PR on GitHub, adds a reaction to the Slack request and replies in its thread. The reply text is pre-filled in the confirm dialog and can be edited.
- **Expand:** opens the full list in its own window.

![Start review dialog](docs/screenshots/review-queue-start-review.png)

You choose the model and effort for each job. Claude models run in Claude Code and the GPT models run in Codex. Review and Fix keep separate model and effort selections.

![Start fix dialog](docs/screenshots/review-queue-start-fix.png)

Clicking **Start review** or **Start fix** closes the dialog at once. A job row appears in the PR's details dialog with "Setting up worktree…", then becomes a normal job with an **Agent** button that jumps to the agent's tab. If setup fails, the row turns red with the reason and a **Dismiss** button.

### Requirements

- `gh` signed in (GitHub CLI)
- `claude` (Claude Code) signed in, with the Slack connector enabled; it is used to read and post in Slack
- `codex` only if you want Codex reviewers
- `node` (a version that runs `.ts` files directly) and `git`
- A local clone of each repo you review (by default in `~/Projects/<repo>`, see `reposDir` and `repoPaths`). Review and Fix run in worktrees created under `worktreesDir`, and a worktree is removed when its job's tab closes.

### Config

Config lives outside the mod, in `~/.config/herdr-app/data/review-queue/config.json`. Copy [`mods/review-queue/config.example.json`](mods/review-queue/config.example.json) there and edit it. The mod won't load PRs until `slackChannels` and `githubRepos` are set.

Only `slackChannels` and `githubRepos` are required. Everything else has a default.

| Key | Default | What it does |
|---|---|---|
| `slackChannels` | none, required | Channel names (without `#`) to scan for review requests |
| `githubRepos` | none, required | Repos (`owner/repo`) your own PRs are listed from; the first one is also used for bare `#123` mentions in Slack |
| `scanIntervalSeconds` | `300` | How often Slack is scanned (minimum 60) |
| `refreshIntervalSeconds` | `60` | How often GitHub status is refreshed (minimum 15); applies after a herdr restart |
| `mergedWithinDays` | `7` | How long merged PRs stay listed (minimum 1) |
| `approveEmoji` | `github-approve` | Slack reaction added when you approve |
| `model` | `claude-haiku-5-5` | Claude model used for the Slack scan and for posting to Slack |
| `reposDir` | `~/Projects` | Where your clones live: a PR in `owner/repo` is worked on in `<reposDir>/repo` |
| `repoPaths` | `{}` | Per-repo clone locations that override `reposDir`, e.g. `{"owner/repo": "~/code/repo"}` |
| `worktreesDir` | `~/.herdr/worktrees` | Where Review and Fix create their worktrees |
| `ghPath` | auto-detected | Path to the `gh` CLI, if it isn't found on your `PATH` (also checks Homebrew locations) |
| `claudePath` | `claude` on `PATH` | Path to the `claude` CLI |
| `herdrPath` | auto-detected | Path to the `herdr-app` CLI |
| `models` | built in | The models offered in the Start review and Start fix dialogs. A list of `{"harness": "claude" or "codex", "id", "name", "efforts": [...], "def": "<one of efforts>"}`. The built-in list is the Claude Fable, Opus, Sonnet and Haiku models and four Codex GPT models |
| `fixTools` | read, edit and write tools plus `git`, `gh`, `make` and `pnpm` | The tools the Claude Fix agent may use, as Claude Code `--allowedTools` entries such as `"Bash(git:*)"`. Narrow or extend this to fit your repos |
| `extraReviewInstructions` | empty | Text added to every review prompt, for example your team's review standards |
| `extraFixInstructions` | empty | Text added to every fix prompt, for example how to run your checks |
| `requestChannel` | first of `slackChannels` | Channel the Request review button posts to |
| `requestMessage` | ``Please review: `{title}` {url}`` | Template for that message, one line; `{url}` is required, `{title}` is optional |
| `slackWorkspace` | none | Your Slack workspace name (`acme` for `acme.slack.com`). Makes the Slack link in the details dialog a direct permalink; without it the link goes through slack.com |
| `slackReplyOnReview` | `true` | Reply in the Slack thread with a link when a review is posted |
| `reviewReplyText` | `Added review comments:` | The text before the link in that reply (one line) |
| `approveReplyText` | `Approved #{number}` | The reply Approve posts in the request thread, after adding the emoji (one line; `{number}` is the PR number) |

Each key can also be set with an environment variable: `REVIEW_QUEUE_CHANNELS` and `REVIEW_QUEUE_REPOS` (comma separated), `REVIEW_QUEUE_INTERVAL`, `REVIEW_QUEUE_REFRESH`, `REVIEW_QUEUE_MERGED_DAYS`, `REVIEW_QUEUE_APPROVE_EMOJI`, `REVIEW_QUEUE_MODEL`, `REVIEW_QUEUE_REPLY_TEXT`, `REVIEW_QUEUE_REQUEST_MESSAGE`. Set `REVIEW_QUEUE_DATA` to move the data directory; `config.json`, `state.json` and `snapshot.json` all live there.

### Layout block

Add it as a block in your layout, for example in the sidebar:

```json
{ "id": "reviews", "type": "block", "size": { "weight": 1 }, "min": 90,
  "content": { "mod": "review-queue", "props": { "compact": true } } }
```

### What it does on your behalf

Know these before you click:

- **Approve** approves the PR on GitHub and reacts in Slack.
- **Request review** posts a new message in your Slack channel as you. The PR title is part of the message, so a title containing odd text is posted as written.
- **Review** runs a Claude or Codex agent that posts a review on the PR as you, then replies in the Slack thread.
- **Fix** runs an agent that pushes commits to the PR branch (never force-pushes), replies on each thread and resolves it. The agent's `git`, `gh`, `make` and `pnpm` access is broad, and the no-force-push and no-merge rules are instructions in its prompt, not permission limits.
- Fix only works on open PRs whose branch is in the same repo (not a fork), and needs a local clone.
- Fix works through a temporary local branch (`herdr-fix-<number>-<id>`) in its worktree. If it leaves uncommitted or unpushed changes, the worktree is kept and you get a notification.
- Committing from a Codex fix agent in a linked worktree under Codex's sandbox hasn't been tested.

The mod runs `git`, `gh`, `node`, `claude` and `codex`, reaches GitHub and Slack, and reads and writes files in `~/.herdr/worktrees` and its data directory.

The engine is plain TypeScript in [`mods/review-queue/engine/`](mods/review-queue/engine), run by `node` with no install step.

---

## daily-spend

A chip in the header showing what you've spent on AI today. It's colored from green to red as the day's spend approaches your budget, and clicking it shows the breakdown by model.

![Daily spend chip](docs/screenshots/daily-spend-chip.png)

![Daily spend breakdown](docs/screenshots/daily-spend-popup.png)

### Requirements

`pnpm` and network access (with the default `command`). It runs the command through your login shell every `refreshSeconds` (and once when it starts), so the first run downloads [codeburn](https://www.npmjs.com/package/codeburn). Until the first result arrives the chip shows `$–`.

### Config

The mod creates `~/.config/herdr-app/data/daily-spend/config.json` with the defaults below the first time it runs, so you can find and edit it. Changes are read when herdr starts or the mod reloads.

| Key | Default | What it does |
|---|---|---|
| `dailyBudget` | `100` | Daily spend, in dollars, at which the chip is fully red. The color moves from green at $0 to red at this amount |
| `refreshSeconds` | `60` | How often the spend is re-read (minimum 15) |
| `command` | `pnpm dlx codeburn today --format json` | The command that prints today's usage as JSON. It must print the same shape as codeburn's JSON output |
| `shell` | `/bin/zsh` | The shell that runs `command` as a login shell (`<shell> -lc`), so `pnpm` is found on your `PATH` |

### Layout block

It's a block mod, so it needs its own block next to your tab bar. For example, turn the tab bar's block into a row:

```json
{ "id": "header", "type": "row", "size": { "px": 46 }, "children": [
  { "id": "tabs", "type": "block", "content": { "mod": "tabs" }, "size": { "weight": 1 }, "window_drag": true },
  { "id": "daily-spend", "type": "block", "content": { "mod": "daily-spend" }, "size": { "px": 88 } }
] }
```

Make the `daily-spend` block wider if your amounts run long.

### Developing the review-queue mod

The mod UI is `main.js` plus `lib/` (state helpers, queues, prompts, widgets). Everything that talks to GitHub or Slack lives in `engine/`, a small TypeScript CLI run with Node's native type stripping. Tests need no framework:

```sh
cd mods/review-queue/engine
pnpm install
pnpm test        # node --test, always in dry-run mode, never touches Slack or GitHub
pnpm typecheck   # tsc --noEmit
```

Engine errors are appended to `engine.log` in the mod's data folder (`~/.config/herdr-app/data/review-queue/`).
