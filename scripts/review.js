/* eslint-disable no-console */
import OpenAI from "openai";
import { execFileSync } from "node:child_process";
import { extractValidLines, frontendDiff, requestReview } from "./review-input.js";

const diff = frontendDiff(process.env.BASE_SHA, process.env.COMMIT_SHA);
const prNumber = process.env.PR_NUMBER;
const repo = process.env.REPO;
const commitSha = process.env.COMMIT_SHA;

if (!diff || diff.trim().length === 0) {
  console.log("No relevant changes.");
  process.exit(0);
}

const client = new OpenAI();

/**
 * Normalize comment body for dedupe comparison
 */
function normalizeBody(str) {
  return str.trim().replace(/\s+/g, " ");
}

/**
 * Fetch existing PR comments
 */
function getExistingComments() {
  return JSON.parse(execFileSync("gh", ["api", "--paginate", "--slurp", `repos/${repo}/pulls/${prNumber}/comments`], { encoding: "utf8" })).flat();
}

/**
 * Build lookup set for deduplication
 */
function buildExistingSet(comments) {
  const set = new Set();

  for (const c of comments) {
    if (!c.path || !c.line || !c.body) continue;

    const key = `${c.path}:${c.line}:${normalizeBody(c.body)}`;
    set.add(key);
  }

  return set;
}

const validLinesByFile = extractValidLines(diff);

const fileLineHints = Object.entries(validLinesByFile)
  .map(([file, lines]) => {
    const sample = lines.slice(0, 20).join(", ");
    return `${file}: [${sample}${lines.length > 20 ? ", ..." : ""}]`;
  })
  .join("\n");

const prompt = `You are a senior React engineer reviewing a pull request.

Your job is to identify meaningful, real-world issues—not stylistic or trivial ones.

Focus on:
- React hook correctness (dependencies, stale closures)
- unnecessary re-renders
- async safety (race conditions, stale state updates)
- component structure and separation of concerns
- state management issues
- performance pitfalls

STRICT RULES:
- ONLY comment on lines that were added in this diff
- ONLY use valid file/line combinations provided
- DO NOT invent line numbers
- DO NOT comment on formatting, lint, or naming style
- Skip uncertain or low-confidence comments

Each comment MUST include:
- severity: "high" | "medium" | "low"
- category: "hooks" | "performance" | "async" | "structure" | "state"
- a concise, technical, actionable explanation
- a suggested fix when possible

Severity guidelines:
- high → likely bug, broken logic, race condition, incorrect hook usage
- medium → architectural concern, maintainability risk, inefficient pattern
- low → minor optimization or improvement

Be concise, technical, and actionable.

Return ONLY valid JSON in this format:

{
  "comments": [
    {
      "file": "exact/file/path.tsx",
      "line": valid_line_number,
      "severity": "high",
      "category": "hooks",
      "body": "Explain the issue and suggest a fix"
    }
  ],
  "summary": "Grouped summary by severity with key risks highlighted"
}

Valid file/line targets:
{{FILE_LINE_HINTS}}

Here is the diff:
{{DIFF}}
`
  .replaceAll("{{FILE_LINE_HINTS}}", fileLineHints)
  .replaceAll("{{DIFF}}", () => diff);

async function run() {
  try {
    const { comments, summary } = await requestReview(client, prompt);

    if (comments.length === 0) {
      console.log("No valid comments.");
      process.exit(0);
    }

    const existingComments = getExistingComments();
    const existingSet = buildExistingSet(existingComments);

    let posted = 0;
    let failed = 0;

    const grouped = {
      high: [],
      medium: [],
      low: [],
    };

    for (const c of comments) {
      const validLines = validLinesByFile[c.file] || [];

      if (!validLines.length) {
        console.log(`Skipping unknown file: ${c.file}`);
        continue;
      }

      if (!validLines.includes(c.line)) {
        console.log(`Skipping invalid line ${c.line} in ${c.file}`);
        continue;
      }

      const normalized = normalizeBody(c.body);
      const key = `${c.file}:${c.line}:${normalized}`;

      if (existingSet.has(key)) {
        console.log(`Skipping duplicate comment on ${c.file}:${c.line}`);
        continue;
      }

      const severity = (c.severity || "").toLowerCase();
      if (grouped[severity]) {
        grouped[severity].push(c);
      }

      try {
        execFileSync("gh", ["api", `repos/${repo}/pulls/${prNumber}/comments`, "--input", "-"], {
          input: JSON.stringify({ body: c.body, commit_id: commitSha, path: c.file, side: "RIGHT", line: c.line }),
        });
        existingSet.add(key);
        posted++;
      } catch (err) {
        console.error("Failed to post comment:", err.message);
        failed++;
      }
    }

    if (failed > 0) {
      console.error(`${failed} comment(s) failed to post.`);
      process.exit(1);
    }

    const buildSection = (title, items) => {
      if (!items.length) return "";
      return `### ${title}\n` + items.map(i => `- ${i.body}`).join("\n");
    };

    const groupedSummary = `
## 🔍 Codex Review Summary

${buildSection("🔴 High Severity", grouped.high)}
${buildSection("🟠 Medium Severity", grouped.medium)}
${buildSection("🟢 Low Severity", grouped.low)}

---

${summary}
`;

    if (posted === 0) {
      console.log("No new comments to post.");
      return;
    }

    execFileSync("gh", ["pr", "comment", prNumber, "--body-file", "-"], { input: groupedSummary });
  } catch (err) {
    console.error("Codex failed:", err.message);
    process.exit(1);
  }
}

run();