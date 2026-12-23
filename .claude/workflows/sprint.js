export const meta = {
  name: 'sprint',
  description: 'Run one Eights work item through its roles: spec, design, plan (stop for the owner), build with QA, look, review, checks',
  whenToUse: 'The producer runs an item. args: {item: "123-short-title", brief: "what to build or the issue"} to spec and plan. Add plan: "<path>" to build an approved plan. See docs/sprints/README.md.',
  phases: [
    { title: 'Spec', detail: 'product-designer writes the spec with acceptance checks' },
    { title: 'Design', detail: 'ui-designer designs a visible change' },
    { title: 'Plan', detail: 'tech-lead writes the plan; stops for the owner unless approved' },
    { title: 'Build', detail: 'per task: programmer implements, qa-tester verifies' },
    { title: 'Look', detail: 'ui-designer checks a visible change on screen' },
    { title: 'Review', detail: 'tech-lead reviews the branch; one fix round' },
    { title: 'Checks', detail: 'qa-tester runs the suites docs/testing.md calls for' },
  ],
}

const item = args && args.item
if (!item) throw new Error('Pass args {item: "123-short-title", brief: "..."} (or plan: "<path>" to build)')
const slug = String(item).toLowerCase().replace(/[^a-z0-9-]+/g, '-')
const branch = args.branch || slug
const base = args.base || 'origin/main'
const folder = `docs/sprints/${slug}`
const REPO = args.repo || '.'
const MAX_ATTEMPTS = args.max_attempts || 3

const IN_REPO = `The project is the git repo at ${REPO}: cd into it before any command and read every path relative to it. ` +
  `Follow CLAUDE.md and docs/testing.md. Never report a check as passed unless you saw it pass.`
const ON_BRANCH = `Work on git branch ${branch}: switch to it, creating it from ${base} (after git fetch) if it does not exist. ` +
  `Commit there. Never push, never merge.`

// Runs one role. It can fail to start when the session has no roles registered or the
// model its file names is unavailable. Then an agent on the session's own model reads
// the role file instead.
async function role(name, prompt, opts) {
  const full = `${IN_REPO} ${prompt}`
  try {
    const result = await agent(full, { ...opts, agentType: name })
    if (result !== null) return result
    log(`${name} did not finish; using the role file on the session's model instead`)
  } catch (e) {
    log(`${name} could not start (${e && e.message}); using the role file on the session's model instead`)
  }
  return agent(
    `You are the ${name} for this project. First read ${REPO}/.claude/agents/${name}.md and follow it as your role. ${full}`,
    opts)
}

const strings = { type: 'array', items: { type: 'string' } }
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) })
const bugs = { type: 'array', items: object({
  summary: { type: 'string' },
  severity: { type: 'string', enum: ['blocker', 'major', 'minor'] },
}) }

const SPEC = object({ spec_path: { type: 'string' }, acceptance_checks: strings, changes_ui: { type: 'boolean' }, questions_for_owner: strings })
const DESIGN = object({ questions_for_owner: strings })
const PLAN = object({
  plan_path: { type: 'string' },
  tasks: { type: 'array', items: object({ id: { type: 'string' }, title: { type: 'string' } }) },
  questions: strings,
})
const IMPL = object({ files: strings, tests_added: strings, checks_ran: strings, checks_passed: { type: 'boolean' }, left_over: { type: 'string' } })
const QA = object({ passed: { type: 'boolean' }, checks_ran: strings, not_run: strings, tests_added: strings, bugs })
const LOOK = object({ looked: { type: 'boolean' }, images: strings, bugs })
const CHECKS = object({ head_sha: { type: 'string' }, passed: { type: 'boolean' }, results: strings, failures: strings, not_run: strings })
const REVIEW = object({ head_sha: { type: 'string' }, verdict: { type: 'string', enum: ['approve', 'changes_needed'] }, issues: strings })

const serious = (list) => list.filter(b => b.severity !== 'minor')

// A task moves on when QA passed it, really checked it and left nothing worse than minor open.
function qaAccepts(qa) {
  return Boolean(qa && qa.passed && qa.checks_ran.length && !serious(qa.bugs).length)
}

// ---- Spec, design and plan ----
let planPath = args.plan
let ui = args.ui
if (!planPath) {
  let specPath = args.spec
  if (!specPath) {
    phase('Spec')
    const spec = await role('product-designer',
      `Sprint item "${item}": ${args.brief || 'no brief given, so read the issue its number names'}. ` +
      `Write ${folder}/spec.md with acceptance checks. ${ON_BRANCH}`,
      { schema: SPEC, label: `spec:${slug}` })
    if (!spec) return { status: 'stopped', at: 'spec', reason: 'the product designer did not finish' }
    specPath = spec.spec_path
    ui = ui ?? spec.changes_ui
    if (spec.questions_for_owner.length) {
      return { status: 'needs-owner', at: 'spec', branch, ui, spec_path: specPath, questions: spec.questions_for_owner }
    }
  }

  // Without a fresh spec to say otherwise, assume a screen changes.
  ui = ui ?? true
  if (ui) {
    phase('Design')
    const design = await role('ui-designer',
      `Design the visible part of sprint item "${item}" in the Design section of ${specPath}. If that section is already complete, change nothing. ${ON_BRANCH}`,
      { schema: DESIGN, label: `design:${slug}` })
    if (!design) return { status: 'stopped', at: 'design', reason: 'the UI designer did not finish' }
    if (design.questions_for_owner.length) {
      return { status: 'needs-owner', at: 'design', branch, ui, spec_path: specPath, questions: design.questions_for_owner }
    }
  }

  phase('Plan')
  const plan = await role('tech-lead',
    `Write the plan for sprint item "${item}" from ${specPath} as ${folder}/plan.md. ${ON_BRANCH}`,
    { schema: PLAN, label: `plan:${slug}` })
  if (!plan) return { status: 'stopped', at: 'plan', reason: 'the tech lead did not finish' }
  if (!args.approved) {
    return { status: 'plan-review', branch, ui, spec_path: specPath, plan_path: plan.plan_path, tasks: plan.tasks, questions: plan.questions }
  }
  planPath = plan.plan_path
}
ui = ui ?? true

// ---- Build ----
phase('Build')
const outline = await role('tech-lead',
  `On branch ${branch}, list the tasks in ${planPath} in order, with the id and title the plan gives each. Change nothing.`,
  { schema: PLAN, effort: 'low', label: 'read-plan' })
if (!outline || !outline.tasks.length) return { status: 'stopped', at: 'build', reason: 'could not read tasks from the plan' }

let first = 0
if (args.start_at) {
  first = outline.tasks.findIndex(t => t.id === String(args.start_at))
  if (first < 0) return { status: 'stopped', at: 'build', reason: `no task "${args.start_at}" in the plan`, tasks: outline.tasks }
}

const fix = (what, problems, label, title) => role('programmer',
  `Fix these on sprint item "${item}" (plan ${planPath}). ${what}: ${JSON.stringify(problems)}. ` +
  `Fix causes, never a test's limits or baselines to hide them. ${ON_BRANCH}`,
  { schema: IMPL, phase: title, label })

const done = []
for (const task of outline.tasks.slice(first)) {
  let feedback = ''
  for (let attempt = 1; ; attempt++) {
    const impl = await role('programmer',
      `Implement task ${task.id} ("${task.title}") of ${planPath}. ${feedback} ${ON_BRANCH}`,
      { schema: IMPL, phase: 'Build', label: `build:${task.id}#${attempt}` })
    const qa = await role('qa-tester',
      `Verify task ${task.id} ("${task.title}") of ${planPath} with focused checks. Pass it when every check passed and no bug is worse than minor. The programmer reports: ${JSON.stringify(impl)}. ${ON_BRANCH}`,
      { schema: QA, phase: 'Build', label: `qa:${task.id}#${attempt}` })
    const accepted = qaAccepts(qa)
    log(`${task.id} attempt ${attempt}: ${accepted ? 'accepted' : 'not accepted'}`)
    if (accepted) { done.push({ task, attempts: attempt, minor: qa.bugs, not_run: qa.not_run }); break }
    if (attempt >= MAX_ATTEMPTS) return { status: 'needs-owner', at: 'build', branch, ui, plan_path: planPath, task, attempts: attempt, qa, done }
    feedback = qa
      ? `QA did not accept the last attempt. Fix this first: ${JSON.stringify({ bugs: qa.bugs, checks: qa.checks_ran, not_run: qa.not_run })}.`
      : 'QA did not finish on the last attempt. Check that the work is complete and committed.'
  }
}

// ---- Look ----
let look = null
if (ui) {
  const lookAt = (n) => role('ui-designer',
    `Check the built result of sprint item "${item}" on branch ${branch} against the design in its spec, by looking at it. Change no code. Save images outside the repo.`,
    { schema: LOOK, phase: 'Look', label: `look#${n}` })
  phase('Look')
  look = await lookAt(1)
  if (look && look.looked && serious(look.bugs).length) {
    await fix('The UI designer found', look.bugs, 'look-fix', 'Look')
    look = await lookAt(2)
  }
  if (!look || !look.looked || serious(look.bugs).length) return { status: 'needs-owner', at: 'look', branch, ui, plan_path: planPath, look, done }
}

// ---- Review ----
// Before the full suites, because a review fix would invalidate them.
const reviewBranch = (label, extra) => role('tech-lead',
  `Review branch ${branch} against ${base} for sprint item "${item}" (plan ${planPath}). The full suites run after you. ${extra}`,
  { schema: REVIEW, phase: 'Review', label })
phase('Review')
let review = await reviewBranch(`review:${slug}`, `QA of each task: ${JSON.stringify(done)}.`)
if (review && review.verdict === 'changes_needed') {
  const issues = review.issues
  await fix('The review found', issues, `review-fix:${slug}`, 'Review')
  review = await reviewBranch(`re-review:${slug}`, `Earlier issues: ${JSON.stringify(issues)}.`)
}
if (!review || review.verdict !== 'approve') return { status: 'needs-owner', at: 'review', branch, ui, plan_path: planPath, review, look, done }

// ---- Checks ----
const runChecks = (n, scope) => role('qa-tester',
  `Run the checks docs/testing.md requires for the final diff of ${branch} against ${base}, on its committed head. ${scope} ` +
  `Run a suite that may outlast a foreground command in the background, and wait for it to finish before you return. ` +
  `List every required check that could not run in not_run with the reason. Change no application code. ${ON_BRANCH}`,
  { schema: CHECKS, phase: 'Checks', label: `checks#${n}` })
phase('Checks')
let fixed = []
let checks = await runChecks(1, `The plan is ${planPath}.`)
for (let n = 2; checks && !checks.passed && n <= MAX_ATTEMPTS; n++) {
  fixed = [...fixed, ...checks.failures]
  await fix('These checks failed', checks.failures, `checks-fix#${n}`, 'Checks')
  checks = await runChecks(n, `Earlier results: ${JSON.stringify(checks)}. Rerun what failed and what the fix affects. Report the whole set.`)
}
if (!checks || !checks.passed) return { status: 'needs-owner', at: 'checks', branch, ui, plan_path: planPath, checks, review, look, done }

// A review applies to an exact commit, so fixes made for a check need one too.
if (fixed.length) {
  review = await reviewBranch(`final-review:${slug}`, `You approved ${review.head_sha}. Review what changed since, which fixed these failed checks: ${JSON.stringify(fixed)}.`)
}

const ready = review && review.verdict === 'approve'
return { status: ready ? 'ready-for-pr' : 'needs-owner', at: 'done', branch, ui, plan_path: planPath, done, look, review, checks }
