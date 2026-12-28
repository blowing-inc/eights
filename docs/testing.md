# Testing Eights

This is the canonical policy for choosing, running and reporting checks. Test in proportion to what a change can break. The [README](../README.md#running-tests) explains what each suite does, and `package.json` defines the commands. The user's explicit instructions and required repository gates always come first.

## Choose a level

Classify the actual change and what depends on it before starting. Classify again from the final branch diff. Mixed changes combine the relevant checks. When the impact is shared, broad or unclear, go up a level.

| Level | Change | Checks |
|---|---|---|
| **0. Documentation** | Prose only | Inspect the diff, formatting, links and anchors. Check facts against current code, commands and policy. Skip application suites. |
| **1. Cosmetic** | Appearance or copy, with no change in behavior | Lint applicable code. Check the affected scenarios, accessibility and screenshots at relevant sizes and themes. |
| **2. Functional** | Behavior within a known area | Lint, unit tests with coverage, a build, and the relevant browser, integration, accessibility and visual checks. |
| **3. High risk** | Authority, sessions, saves, schema, Realtime, dependencies, cross-cutting work or a release candidate | Level 2, plus every affected system with its failure, permission and recovery paths. Run broad regression suites when the impact is cross-cutting or uncertain. |

State the level, the planned checks and who runs the expensive ones before starting them.

## Match the suite to the change

Start here, then add whatever the diff shows is affected.

| Change | Start with | Add when relevant |
|---|---|---|
| Game rules, lineage, awards, narrative | The matching `src/*.test.js`, plus `simulation` for `gameLogic.js` | `test:integrity`, `test:schema` and `test:stack` for outcomes or saved data. `mechanics.live.js` for draws, merges, evolutions or series |
| Voting, matchup or results UI | `matchup.pw.js`, `results.pw.js`, `round-editor.pw.js`, affected smoke tests | Visual and accessibility `-g matchup`. `resilience.live.js` for saves or live updates |
| Navigation, `App.jsx`, joining, unsaved work | `roomNavigation.test.js`, `navigation.pw.js`, `workshop.pw.js` | `results.pw.js` for leaving a finished game. `resilience.live.js` for rejoining |
| Workshop, sign-in, registration | `identity.test.js`, `workshop.pw.js`, `navigation.pw.js` | `test:stack` for identity, ownership or session changes |
| Shared CSS or components | Lint for JSX, full `test:visual` and `test:a11y`, `long-text.pw.js` | `workshop.pw.js` and `game.live.js`, which keep their own screenshots |
| Portraits in Eights | Portrait unit tests, `portraits.pw.js`, `draw-first.pw.js` | `test:portraits` for saving, ownership or the Edge Function |
| Portrait editor build | `npm test -- portrait-editor`, `portrait-editor.pw.js` | `test:portraits` for messages or the file format |
| `supabase.js`, sessions, room saves, host authority | Matching unit tests, `test:stack`, `resilience.live.js` | Full `test:playthrough` |
| Migrations | `test:schema`, `test:stack` | The live specs that use the changed data. `test:portraits` for Storage |
| Edge Functions | `test:stack` for admin functions, `test:portraits` for `portraits` and portrait removal | `test:schema` if SQL changed too |
| Startup, bundle size, polling, request volume | `test:perf` | `test:browser` |
| Dependencies, Node, Vite or Cloudflare config | `npm audit --audit-level=high`, unit coverage, build, `node scripts/check-release.js`, deploy dry run | Suites that use the dependency. All offline browser suites for React, Vite, Playwright or the browser image |
| Review script | `test:review` | |
| Tests or fixtures | The changed spec and every spec importing the changed fixture | The whole suite for runner or config changes |

## Commands

Run from the repository root with the Node version in `.nvmrc`, after `npm ci`. Replace the example filters.

```bash
# Fast checks, no Docker or Podman
npx eslint src/screens/VoteScreen.jsx
npm test -- src/gameLogic.test.js
npm test -- src/gameLogic.test.js -t "applyWinner"
npm test -- simulation -t "series seed 42$"

# See which offline browser tests a filter selects, without running them
npx playwright test --list navigation.pw.js -g "Archive"

# Offline browser checks, Docker or Podman required
npm run test:browser -- matchup.pw.js results.pw.js
npm run test:browser -- navigation.pw.js --project=phone -g "Archive"
npm run test:visual -- --project=small-dark -g "draft"
npm run test:a11y -- --project=small-dark -g "matchup"

# Isolated Supabase, Docker or Podman required, one at a time
npm run test:playthrough -- resilience.live.js -g "lost delegates"
npm run test:portraits -- -g "lost replies"
```

### Runner limits

- **Lint.** `npm run lint` always covers the repository, even with a path appended. Use `npx eslint <file>` to target. Warnings do not fail it. CSS and `supabase/functions/` are not linted.
- **Coverage.** `npm run test:coverage` runs every unit test, including smoke tests and simulations. Do not also run `npm test` on the same revision. Its thresholds cover the pure modules listed in `vite.config.js`, so use `npm test` for a filtered run.
- **Browser projects.** `test:browser` has `desktop` and `phone`. `test:visual` has `small`, `mobile`, `tablet` and `wide`, each with `-light` or `-dark`. `test:a11y` has only `small-dark` and `wide-light`. It scans the visual scenarios without comparing pixels.
- **Tests tagged `@once`.** `phone` skips them. Tag a test when it checks requests, saves, files or keyboard handling that cannot differ by screen size. Leave layout, touch, scrolling and motion untagged so they run at both sizes. To run a tagged test at phone size while investigating, remove its tag.
- **Built app.** Every browser suite builds the app once and serves the result, which loads far faster than a development server. All but `test:perf` use React's development build, so its warnings and StrictMode still apply. Pages keep their source paths, so a test can hold back or fail `**/src/screens/X.jsx*`.
- **Workers.** All but `test:perf` use one worker per core, up to four, and spread the tests inside a file over them. A test must not depend on an earlier one in its file. Live tests share one database, so give each its own usernames. Override with `-- --workers=2` on a busy machine.
- **Traces.** A failed test keeps a trace, except in the stack suites and `portrait-editor.pw.js`, where recording took about a third of the time. Use `-- --trace on` with the failing test to get one.
- **Database suites.** `test:brackets` and `test:integrity` reuse connections. Each one is reset with `DISCARD ALL` before the next test gets it, and PostgreSQL runs without flushing to disk because the container is thrown away.
- **Results.** Browser runs write to the container's own disk, and `browser/run.js` copies everything to `test-results/` at the end. Chromium cancels downloads that land on a folder mounted from Windows.
- **Offline fixtures.** Browser, visual, accessibility and performance suites simulate Supabase. They cannot prove permissions, saves or Realtime.
- **Stack suites.** Each run starts and removes its own Supabase project. `test:stack` and `test:schema` take no filter. `test:portraits` always runs its API checks first, and a filter narrows only its browser tests. Allow several minutes for startup and real absence timers.
- **Docker and Podman.** Docker works directly, and Podman works on Linux too. `dev:setup` and the `supabase:*` commands detect Podman automatically; for the test runners (which call `docker` directly), run `export PATH="$PWD/scripts/podman:$PATH" CONTAINERS_CONF_OVERRIDE="$PWD/scripts/podman/containers.conf"` first in the same shell (see [Docker and Podman](../supabase/README.md#docker-and-podman)). Without Docker or Podman, record the suites as not run.
- **Chromium only.** Real phones, screen readers, zoom and other browser engines need [manual checks](revival-remaining-work.md#live-playthrough).

Choose the cheapest suite that can prove the point. A layout change does not need a Supabase stack. A permission change does.

## From branch to merge

1. **Branch.** Fetch and start from current `main`. Read the affected code and tests, classify the change and plan the checks.
2. **Iterate.** Run focused unit tests, lint on changed files and the affected scenarios. Save full suites for the candidate.
3. **Candidate.** Commit, review the whole diff and reclassify it. Run the checks for its level once against that commit. A build followed by `npm run deploy:check -- --prebuilt` avoids building twice. `npm run deploy:check` alone also builds.
4. **Review.** Open the PR with its evidence. Independent review applies to an exact commit and should probe gaps and edge cases, not repeat suites that already passed.
5. **Review fixes.** Rerun the failing or corrected case and its affected neighbors. Expand only if the fix reaches further. Push, resolve the thread and report the new commit for review.
6. **Before merge.** Complete the [final check](#final-check-before-merge). Merge only when authorized.

```bash
git fetch origin main
git diff --check origin/main...HEAD
git diff --stat origin/main...HEAD
```

### Releases

A release candidate is Level 3. It needs the full regression suites and the [deployment checklist](deployment.md#1-before-going-online), including its manual playthrough. An ordinary PR does not.

`npm run release:check` contacts the selected hosted backend, then builds and does a dry run. Use it only for an intended release. `npm run deploy` publishes and always needs explicit authorization.

## Hosted workflows and gates

Availability changes, so check it for each PR:

```bash
gh workflow list --all --repo blowing-inc/eights
gh pr checks <number> --required --repo blowing-inc/eights
```

Omit `--required` to see all reported checks, including optional checks from integrations such as Cloudflare.

- **Enabled workflows** own the suites they run. Avoid a duplicate full local run unless you need the result sooner or are diagnosing a failure.
- **Disabled workflows** report nothing, which is not a pass. Run the relevant local equivalents from `.github/workflows/` for the level and record the gap. Do not run a whole workflow just because it is disabled.
- **Codex review** is an aid. Its job succeeds without reviewing when no API key is set. It sees only added or modified code under `src/`, up to 10 files, and cuts long diffs short. When it did not review, independent review still applies.
- **Settings** stay as they are unless the user asks for a change.
- **Known Cloudflare failures** on the `Cloudflare Pages` and `Workers Builds: eights` checks can be ignored. Investigate if the change touches the build or hosting, or the failure looks different. Branch protection and required checks still apply.
- **Polling** CI is unnecessary unless requested.

## Share the machine

- Give each expensive suite one owner per revision. Coordinate with the orchestrator or other contributors before starting one.
- Run one of `test:stack`, `test:playthrough` and `test:portraits` at a time per machine, across all worktrees. They share ports 55320–55329 and 8183.
- Run one browser suite at a time per worktree, because they share output directories. Worktrees also share the `eights-browser:local` image tag, so do not run them together when their lockfile, Node or Playwright versions differ.
- Run `test:perf` with nothing else active. Avoid other heavyweight runs together on a constrained machine.
- Lint and focused unit tests can run alongside other light work.
- After an interrupted stack run, remove only the `eights-test-…` project that run created.

## When a check fails

1. **Preserve the evidence.** Keep the output, seed, report, screenshots and commit. The next browser run replaces the report.
2. **Reduce it.** Find the smallest failing file, test, project or seed.
3. **Classify it.**
   - *Regression:* passes on the base and fails on the branch. Fix it.
   - *Pre-existing:* fails the same way on the base. Record it and keep the fix separate unless it blocks this work.
   - *Flake:* passes and fails on the same commit. Find the race, or record the rate and the remaining risk.
   - *Environment:* Docker/Podman, ports, network or load. Fix the environment and rerun.
4. **Reproduce races with a limit.** Choose the count first, such as `--repeat-each=5` on one offline test. Keep stack repeats to two or three.
5. **Fix and rerun** the case, then its affected neighbors. Expand only when the cause justifies it.

Never retry until green. One pass after an unexplained failure is not a pass, so report both results. Never update a baseline, loosen a threshold or skip a test to hide a failure. For an intended visual change, inspect the differences before using `-- --update-snapshots`, then rerun without it.

## Reuse evidence

A passing result belongs to a commit and an environment. Reuse it on a later commit only after checking what changed in between:

```bash
git diff --stat <tested-commit> HEAD
git diff --stat <old-base> origin/main
```

| Change since the run | Rerun |
|---|---|
| Documentation only | Level 0 checks |
| Application code | Suites that exercise it or anything that depends on it |
| Fixtures, baselines or test helpers | Suites that use them |
| Lockfile, `.nvmrc`, build, Playwright or Docker config | Suites that use that tool. All of them if the effect is unclear |
| Migrations, Edge Functions or `supabase/config.jsonc` | Affected database, stack and storage suites |
| Base branch moved | Suites covering any overlap or shared dependency, on the updated branch |
| Different Node version, machine or environment | Suites sensitive to it. Always performance |

Record why reused evidence still applies. If you cannot explain it, rerun the check.

## Final check before merge

```bash
git fetch origin main
git diff --stat origin/main...HEAD
git log --oneline HEAD..origin/main
gh pr view <number> --repo blowing-inc/eights --json headRefOid,baseRefOid,isDraft,mergeStateStatus,reviewDecision
```

- The final diff contains only intended changes and still matches its level.
- The PR head is the commit that was reviewed and tested, or the later changes have been assessed and reviewed.
- New commits on the base have been checked for overlap. Invalidated checks have been rerun.
- Review findings are resolved, required gates pass, and skips and remaining risks are recorded.

If the head or base changes after this, repeat the check.

## Evidence template

Put this in the PR or handoff. Leave out credentials and player data.

```markdown
**Level:** 2, functional. Why, and which systems are affected.
**Revision:** head `<sha>`, base `<sha>`
**Environment:** OS, Node version, Docker/Podman or none, hosted workflow status

| Check | Commit | Result |
|---|---|---|
| `npm run test:coverage` | `<sha>` | Pass, N tests |

**Reused:** check, tested commit and why it still applies, or none
**Failures:** cause, classification and reruns, or none
**Not run:** check and reason, or none
**Remaining risks:** manual checks, limits and follow-ups
```
