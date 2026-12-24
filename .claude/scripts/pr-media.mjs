#!/usr/bin/env node
// Put a pull request's screenshots and recordings on the pr-media branch and print the
// Markdown that shows them in the PR body.
//
//   node .claude/scripts/pr-media.mjs [--folder <name>] [--dry-run] <file.png|.gif|.webp>...
//
// pr-media is an orphan branch that never merges, so the images stay out of main. Each PR
// gets a folder, by default the current branch's name with / written as -. Name the files so
// pairs sort together and say what they show, such as before-result-390.png.
//
// The commit is built with a scratch index, so the working tree, the index and the checked-out
// branch are never touched. When another session pushed first, the script fetches and builds
// again. The links name the commit, so they keep working whatever is pushed later.
// --dry-run builds the commit and prints the Markdown without pushing.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const BRANCH = 'pr-media';

function git(args, opts = {}) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...opts }).trim();
}

function parseArgs(argv) {
  const out = { folder: null, dryRun: false, files: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--folder') out.folder = argv[++i];
    else if (a === '--dry-run') out.dryRun = true;
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else out.files.push(a);
  }
  if (out.files.length === 0) throw new Error('name at least one image');
  for (const f of out.files) {
    if (!existsSync(f)) throw new Error(`${f} does not exist`);
    if (!/\.(png|gif|webp)$/i.test(f)) throw new Error(`${f} is not a .png, .gif or .webp`);
  }
  out.folder ??= git(['rev-parse', '--abbrev-ref', 'HEAD']).replaceAll('/', '-');
  if (!/^[\w.-]+$/.test(out.folder)) throw new Error(`folder "${out.folder}" must be letters, digits, _ . -`);
  return out;
}

function repoUrl() {
  const remote = git(['remote', 'get-url', 'origin']);
  const m = remote.match(/github\.com[:/](.+?)(\.git)?$/);
  if (!m) throw new Error(`origin is not a GitHub remote: ${remote}`);
  return `https://github.com/${m[1]}`;
}

/** The tip of origin/pr-media, or null when the branch does not exist yet. */
function fetchTip() {
  const line = git(['ls-remote', 'origin', `refs/heads/${BRANCH}`]);
  if (!line) return null;
  git(['fetch', '-q', 'origin', `refs/heads/${BRANCH}`]);
  return line.split(/\s+/)[0];
}

function buildCommit(parent, folder, files) {
  const dir = mkdtempSync(join(tmpdir(), 'pr-media-'));
  const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') };
  try {
    if (parent) git(['read-tree', parent], { env });
    else git(['read-tree', '--empty'], { env });
    for (const f of files) {
      const blob = git(['hash-object', '-w', f]);
      git(['update-index', '--add', '--cacheinfo', `100644,${blob},${folder}/${basename(f)}`], { env });
    }
    const tree = git(['write-tree'], { env });
    const message = `Media for ${folder}
`;
    return git(['commit-tree', tree, ...(parent ? ['-p', parent] : [])], { input: message });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function main() {
  const { folder, dryRun, files } = parseArgs(process.argv.slice(2));
  let commit;
  for (let attempt = 1; ; attempt++) {
    commit = buildCommit(fetchTip(), folder, files);
    if (dryRun) break;
    try {
      git(['push', '-q', 'origin', `${commit}:refs/heads/${BRANCH}`]);
      break;
    } catch (e) {
      if (attempt >= 3) throw e;
    }
  }
  const base = `${repoUrl()}/blob/${commit}/${folder}`;
  if (dryRun) console.error(`(dry run: ${commit} was built and not pushed, so these links don't work yet)`);
  for (const f of files) {
    const name = basename(f);
    console.log(`<img src="${base}/${name}?raw=true" alt="${name.replace(/\.(png|gif|webp)$/i, '')}" width="420">`);
  }
}

try {
  main();
} catch (e) {
  console.error(`pr-media: ${e.message}`);
  process.exit(1);
}
