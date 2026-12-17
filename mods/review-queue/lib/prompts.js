import { cfg } from "./store.js";

export function fixPrompt(row, { branch, localBranch, message }) {
  const slug = `${row.owner}/${row.repo}`;
  return [
    `Address the review comments on this pull request: ${row.url}`,
    `Title: ${row.title}`,
    "",
    `Your working directory is a git worktree on branch ${localBranch}, created from origin/${branch}, the PR's head branch. Push your commits with: git push origin HEAD:${branch}. Never force-push.`,
    "",
    "Work through the unresolved review threads one at a time:",
    `1. List the threads: gh api graphql -f query='query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){reviewThreads(first:100){nodes{id isResolved isOutdated path line comments(first:50){nodes{databaseId author{login} body url createdAt}}}}}}}' -f o=${row.owner} -f r=${row.repo} -F n=${row.number}. Skip threads that are already resolved.`,
    "2. For each unresolved thread, read the whole thread, including every reply, plus the PR description and conversation and the code it points at. Check the reviewer's claim against the code yourself; do not take it on trust.",
    "3. Decide whether the comment is valid before changing anything. It is not worth fixing if it is a nitpick (style or preference), out of this PR's scope, already discussed with a decision not to change it or to change it a different way (follow that decision), or simply mistaken. If it is valid, fix it.",
    "4. To fix: make the smallest correct change and follow the repo conventions in AGENTS.md and CLAUDE.md. Run the repo's relevant checks the way its docs say to (its make targets or scripts), not ad-hoc tool commands. Commit with a Conventional Commit message, one commit per logical fix, then push. Do not push if checks fail; fix them first.",
    `5. Reply on the thread. After a fix, say which commit fixed it and how, in one or two sentences: gh api repos/${slug}/pulls/${row.number}/comments/<databaseId of the first comment in the thread>/replies -f body="Fixed in <short sha>: <what you changed>". If you are not fixing it, reply with a short, polite reason: which of the cases above applies and why.`,
    "6. Resolve the thread once you have replied: gh api graphql -f query='mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}' -f id=<thread id>.",
    "",
    "Rules: only reply to and resolve threads you actually handled. If you cannot tell whether a comment is valid, or it needs a product decision, do not guess: leave the thread unresolved and ask me here in the terminal. Never merge, close or approve the PR, never force-push, and do not touch other branches.",
    "When you are done, print a short table of the threads with your decision for each and the commit or reason.",
    cfg().extraFixInstructions ? `\n${cfg().extraFixInstructions}` : "",
    message?.trim() ? `\nExtra context from the person asking for this:\n${message.trim()}` : "",
  ].join("\n");
}

export function reviewPrompt(row, { hasWorktree, message }) {
  return [
    `Review this pull request: ${row.url}`,
    `Title: ${row.title}`,
    `Author: ${row.author}`,
    "",
    hasWorktree
      ? "Your working directory is a detached checkout of this PR's head commit, so the files here are the PR's real code. Read them for context and repo conventions (AGENTS.md, CLAUDE.md). Use gh (gh pr view, gh pr diff, gh pr checks) for the PR's metadata and diff."
      : "Read the PR with gh (gh pr view, gh pr diff, gh pr checks). The local checkout may not be on the PR branch, so treat gh as the source of truth for the change and use the checkout only for surrounding context and repo conventions (AGENTS.md, CLAUDE.md).",
    "Only raise findings that matter: correctness bugs, security or data-handling problems, and missing or weak tests for risky behavior. Skip nitpicks: style, naming, formatting, wording, personal preference, and anything a linter or formatter would catch. Every finding must be specific, actionable and worth the author's time. If you find nothing significant, say so and post nothing.",
    "When you have findings, post them to the PR as one review with inline comments, so each one is a resolvable thread on the line it is about. Get the head commit with gh pr view --json headRefOid, then submit with gh api repos/<owner>/<repo>/pulls/<number>/reviews --input - (JSON on stdin) using event COMMENT, a short summary body, and a comments array of {path, line, side: \"RIGHT\", body}. Each comment covers one issue: say what is wrong, why it matters, and a suggested fix. Keep them concise. Never approve and never request changes; use event COMMENT only.",
    "Do not push, edit files, or change anything else on GitHub or in the working tree. When you are done, print a short summary of what you posted (or that you posted nothing) here in the terminal.",
    cfg().extraReviewInstructions ? `\n${cfg().extraReviewInstructions}` : "",
    message?.trim() ? `\nExtra context from the person asking for this review:\n${message.trim()}` : "",
  ].join("\n");
}
