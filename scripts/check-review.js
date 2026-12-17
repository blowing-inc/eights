import OpenAI from 'openai'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { extractValidLines, frontendDiff, parseReview, requestReview } from './review-input.js'

const patch = [
  'diff --git a/src/My Game.jsx b/src/My Game.jsx', '--- a/src/My Game.jsx', '+++ b/src/My Game.jsx',
  '@@ -1,2 +1,3 @@', ' context', '-old', '+new', '+++counter', '\\ No newline at end of file',
  '@@ -9 +10 @@', '-before', '+after',
].join('\n')

test('only added lines in a hunk can receive comments', () => {
  assert.deepEqual(extractValidLines(patch)['src/My Game.jsx'], [2, 3, 10])
})

test('review uses separate git arguments and bounded frontend changes', () => {
  const calls = []
  const output = frontendDiff('a'.repeat(40), 'b'.repeat(40), args => {
    calls.push(args)
    return args.includes('-z') ? 'src/My Game.jsx\0src/data.css\0src/$(ignored).js\0' : patch + 'x'.repeat(22000)
  })
  assert.equal(output.length, 20000)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].at(-1), 'src/My Game.jsx')
  assert.throws(() => frontendDiff('main', 'HEAD'))
})

test('reject malformed model output instead of reporting a clean review', () => {
  const comment = { file: 'src/My Game.jsx', line: 2, severity: 'high', body: 'Invalid update' }
  const review = { comments: [comment], summary: 'Check update' }
  assert.deepEqual(parseReview(JSON.stringify(review)), review)
  assert.throws(() => parseReview('{}'))
  assert.throws(() => parseReview(JSON.stringify({ ...review, comments: [{ ...comment, line: 0 }] })))
})

test('the installed review SDK reads a completed response without network access', async () => {
  const review = { comments: [], summary: 'No findings' }
  const client = new OpenAI({
    apiKey: 'offline-test', maxRetries: 0,
    fetch: async (url, options) => {
      assert.ok(String(url).endsWith('/responses'))
      assert.equal(JSON.parse(options.body).input, patch)
      return Response.json({
        object: 'response', status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(review) }] }],
      })
    },
  })
  assert.deepEqual(await requestReview(client, patch), review)
})
