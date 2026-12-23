# Sprints

A sprint takes one issue from a spec to a reviewed branch. The main session is the **producer**. It hands each step to a role, brings the owner only what is theirs to decide, and opens the PR.

GitHub issues stay the source of truth for what is planned and done. Use a sprint for work worth specifying. Fix a small bug directly.

## Roles

Each role is a file in [`.claude/agents/`](../../.claude/agents).

| Role | Does |
|---|---|
| `product-designer` | Writes the spec and its acceptance checks |
| `ui-designer` | Designs a visible change before the code, then looks at the result |
| `tech-lead` | Writes the plan and reviews the branch |
| `programmer` | Builds one task at a time |
| `qa-tester` | Verifies each task and runs the final checks |

## Steps

1. **Spec.** Acceptance checks someone can verify. Questions for the owner stop the sprint here.
2. **Design.** Only when a screen changes.
3. **Plan.** Small tasks in build order. The sprint stops for the owner's approval.
4. **Build.** One task at a time, checked by QA, with up to three attempts.
5. **Look.** The UI designer checks a visible change on screen.
6. **Review.** The tech lead reads the whole diff. One round of fixes. It comes before the full suites, because a fix would invalidate them.
7. **Checks.** The suites [the testing policy](../testing.md) calls for, once, on the reviewed branch. The full browser suite can take over ten minutes, so run it in the background and wait for it. A fix here goes back to the tech lead.
8. **PR.** The producer pushes and opens a draft with the evidence. Merging needs the owner's word.

A large issue with stages gets one sprint and one PR per stage.

## Files

Each sprint keeps its files in `docs/sprints/<item>/`:

- `spec.md` — the spec, with the design
- `plan.md` — the tasks
- `notes.md` — questions, decisions and bugs

Name the item `<issue-number>-<short-title>`, which is also the branch name. This repository is public, so keep credentials, player data and private conversations out. When the work merges, move anything lasting into the document it belongs to and delete the folder. Git keeps it.

## Running one

With the Workflow tool:

```js
// Spec, design and plan. Returns "plan-review", or "needs-owner" with questions.
Workflow({ scriptPath: '.claude/workflows/sprint.js',
  args: { item: '123-short-title', brief: 'Issue 123' } })

// Build an approved plan. Returns "ready-for-pr", or "needs-owner".
Workflow({ scriptPath: '.claude/workflows/sprint.js',
  args: { item: '123-short-title', plan: 'docs/sprints/123-short-title/plan.md', ui: true } })
```

| Argument | Meaning |
|---|---|
| `item` | Required. Names the folder and the branch. |
| `brief` | What to build, or the issue to read |
| `spec` | An existing spec to plan from, after its questions are answered |
| `plan` | An approved plan to build |
| `ui` | `true` or `false`. Says whether a screen changes. When building a plan, set it. |
| `approved` | `true` skips the stop for approval. Only when the owner asked for that. |
| `branch` | A branch name other than the item, for a session limited to one |
| `base` | What the branch starts from and is reviewed against. The default is `origin/main`. For a stacked PR, name the branch below it, such as `origin/123-first-stage`. |
| `start_at` | The task to resume from |
| `max_attempts` | Attempts per task. The default is 3. |
| `repo` | The repository's path, when the session started elsewhere |

Without the Workflow tool, the producer follows the same steps and starts each role with the Agent tool. If a role isn't registered, start a general agent and tell it to read the role's file first. Do the same, on the session's own model, when the model a role's file names is unavailable. Every step uses an agent, so a sprint costs far more than doing the work in one session.

## Showing the work in the PR

A visible change shows before and after images. An animation shows a recording at phone size. `.claude/scripts/pr-media.mjs` puts PNG, GIF and WebP files on a separate `pr-media` branch that never merges, then prints the Markdown for the PR:

```bash
node .claude/scripts/pr-media.mjs --dry-run before-result.png after-result.png
node .claude/scripts/pr-media.mjs before-result.png after-result.png
```

It pushes to that branch, so a session limited to one branch needs the owner's permission first. Use fixtures in every image, never real players.
