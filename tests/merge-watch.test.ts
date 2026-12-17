import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { parseSteps, fill } from '../hooks/register'

const URL = 'https://github.com/owner/repo/pull/53'
const POLL_MS = 3 * 60 * 1000
const run = (args: string) => ({
  command: 'merge-watch',
  args,
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 80 },
}) as const

type Git = { dirty?: boolean; branch?: string; pullFails?: boolean; postMerge?: string }

/**
 * The engine beneath the mod: a session in /repo whose `gh pr view` answers `state`, whose
 * default branch is main, and whose git checkout is as `git` says.
 */
function world(on: On, gh: () => object, git: Git = {}) {
  const submitted: string[] = []
  const toasts: string[] = []
  const ghCalls: string[][] = []
  const gitCalls: string[][] = []
  const out = (stdout: string, exitCode = 0) => ({
    value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  })

  on('session.cwd', () => ({ value: '/repo' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'merge-watch' } }))
  on('ui.status', () => ({ value: undefined }))
  on('fs.read', (_, e, next) => {
    if (e.path === '/repo/.claude/post-merge.md' && git.postMerge !== undefined) return { value: git.postMerge }
    return next(e)
  })
  on('ui.toast', (_, e) => {
    if (typeof e.text === 'string') toasts.push(e.text)
    return { value: undefined }
  })
  on('process.run', (_, e) => {
    const [cmd, sub] = e.argv
    if (cmd === 'gh' && sub === 'pr') {
      ghCalls.push([...e.argv])
      return out(JSON.stringify(gh()))
    }
    if (cmd === 'gh' && sub === 'repo') return out('main\n')
    gitCalls.push([...e.argv])
    if (sub === 'status') return out(git.dirty ? ' M src/index.ts\n' : '')
    if (sub === 'rev-parse') return out(`${git.branch ?? 'feature/thing'}\n`)
    if (sub === 'pull') return out('', git.pullFails ? 1 : 0)
    return out('')
  })
  on('prompt.submit', (_, e) => {
    submitted.push(e.text)
    return { text: e.text }
  })
  on('tool.call', () => ({
    result: { stdout: `Creating pull request...\n${URL}\n`, stderr: '', interrupted: false },
  }))

  return { submitted, toasts, ghCalls, gitCalls }
}

async function openPr($: Engine) {
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'gh pr create --title "x" --body "y"' })
}

test('a merged PR starts a turn that tidies up and asks about releasing', async ($, on) => {
  const clock = mock.clock(on)
  let state = 'OPEN'
  const w = world(on, () => ({
    state,
    mergedAt: state === 'MERGED' ? '2026-12-12T10:00:00Z' : null,
    number: 53,
    title: 'Add a thing',
    baseRefName: 'main',
    headRefName: 'feature/thing',
  }))

  await openPr($)
  expect(w.toasts).toContain('merge-watch: watching #53')

  await clock.advance(POLL_MS)
  expect(w.ghCalls.length).toBe(1)
  expect(w.submitted.length).toBe(0)

  state = 'MERGED'
  await clock.advance(POLL_MS)
  expect(w.submitted.length).toBe(1)
  const text = w.submitted[0]!
  expect(text).toContain('PR #53')
  expect(text).toContain('2026-12-12T10:00:00Z')
  expect(text).toContain('git pull --ff-only')
  expect(text).toContain('git branch -d')
  expect(text).toContain('`feature/thing`')
  expect(text).toContain('Do not release, push or merge')
  expect(text).toContain('End with the checkout on `main`')

  // Merged PRs leave the list: no more checks, no second turn.
  await clock.advance(POLL_MS * 3)
  expect(w.ghCalls.length).toBe(2)
  expect(w.submitted.length).toBe(1)
})

test('a PR that stays open is left alone', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on, () => ({ state: 'OPEN', mergedAt: null, number: 53 }))

  await openPr($)
  await clock.advance(POLL_MS * 4)

  expect(w.ghCalls.length).toBe(4)
  expect(w.submitted.length).toBe(0)
  expect(w.toasts).toEqual(['merge-watch: watching #53'])
})

test('a PR closed without merging shows a toast and starts no turn, then goes back to main', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on, () => ({ state: 'CLOSED', mergedAt: null, number: 53 }))

  await openPr($)
  await clock.advance(POLL_MS)

  expect(w.submitted.length).toBe(0)
  expect(w.toasts.some(t => t.includes('closed without merging'))).toBe(true)
  await clock.advance(POLL_MS)
  expect(w.ghCalls.length).toBe(1)
  expect(w.gitCalls).toContainEqual(['git', 'switch', 'main'])
  expect(w.gitCalls).toContainEqual(['git', 'pull', '--ff-only'])
  expect(w.toasts).toContain('merge-watch: back on main, up to date')
})

test('a merged PR whose base is not main still ends the turn on main', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on, () => ({
    state: 'MERGED',
    mergedAt: '2026-12-12T10:00:00Z',
    number: 53,
    baseRefName: 'release/2026',
    headRefName: 'feature/thing',
  }))

  await openPr($)
  await clock.advance(POLL_MS)

  const text = w.submitted[0]!
  expect(text).toContain('Switch to `release/2026`')
  expect(text).toContain('End with the checkout on `main`, the default branch, up to date with GitHub: switch to it')
})

test('a closed PR leaves a checkout with uncommitted changes where it is', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on, () => ({ state: 'CLOSED', mergedAt: null, number: 53 }), { dirty: true })

  await openPr($)
  await clock.advance(POLL_MS)

  expect(w.gitCalls).not.toContainEqual(['git', 'switch', 'main'])
  expect(w.toasts.some(t => t.includes('uncommitted changes'))).toBe(true)
})

test('a closed PR on main already only pulls, and says when the pull fails', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on, () => ({ state: 'CLOSED', mergedAt: null, number: 53 }), { branch: 'main', pullFails: true })

  await openPr($)
  await clock.advance(POLL_MS)

  expect(w.gitCalls).not.toContainEqual(['git', 'switch', 'main'])
  expect(w.gitCalls).toContainEqual(['git', 'pull', '--ff-only'])
  expect(w.toasts.some(t => t.includes('git pull failed'))).toBe(true)
})

test('/merge-watch adds a PR by hand and lists it', async ($, on) => {
  mock.clock(on)
  world(on, () => ({ state: 'OPEN', mergedAt: null }))
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })

  const added = await $.command.run(run(URL))
  expect(added.text).toContain('watching #53')
  const listed = await $.command.run(run(''))
  expect(listed.text).toContain(URL)
  const stopped = await $.command.run(run('stop #53'))
  expect(stopped.text).toContain('stopped watching #53')
})

const POST_MERGE = `# After a pull request merges

Some prose that is not a step.

- [auto] Switch to \`{default}\` and run \`git pull --ff-only\`.
- [auto] Delete \`{head}\` with \`git branch -d\`.
- [ask] Run \`npm run release\` for #{number}.
- An unmarked step.

<!-- - [auto] a commented-out step -->
\`\`\`
- [auto] inside a fence
\`\`\`
`

test('parseSteps reads marks, defaults to ask, and skips prose, comments and fences', () => {
  expect(parseSteps(POST_MERGE)).toEqual([
    { mode: 'auto', text: 'Switch to `{default}` and run `git pull --ff-only`.' },
    { mode: 'auto', text: 'Delete `{head}` with `git branch -d`.' },
    { mode: 'ask', text: 'Run `npm run release` for #{number}.' },
    { mode: 'ask', text: 'An unmarked step.' },
  ])
  expect(fill('{base} {nope}', { base: 'main' })).toBe('main {nope}')
})

test("a merged PR in a repo with .claude/post-merge.md lists that repo's steps", async ($, on) => {
  const clock = mock.clock(on)
  const w = world(
    on,
    () => ({ state: 'MERGED', mergedAt: '2026-12-17T10:00:00Z', number: 53, baseRefName: 'main', headRefName: 'feature/thing' }),
    { postMerge: POST_MERGE },
  )

  await openPr($)
  await clock.advance(POLL_MS)

  const text = w.submitted[0]!
  expect(text).toContain('.claude/post-merge.md')
  expect(text).toContain('1. [auto] Switch to `main` and run `git pull --ff-only`.')
  expect(text).toContain('2. [auto] Delete `feature/thing` with `git branch -d`.')
  expect(text).toContain('3. [ask] Run `npm run release` for #53.')
  expect(text).toContain('4. [ask] An unmarked step.')
  expect(text).not.toContain('commented-out')
  expect(text).toContain('wait for my answer')
  expect(text).toContain('whatever its mark')
  expect(text).not.toContain('Tidy up the checkout')
})

test('a post-merge file with no steps falls back to the default tidy-up', async ($, on) => {
  const clock = mock.clock(on)
  const w = world(on, () => ({ state: 'MERGED', mergedAt: '2026-12-17T10:00:00Z', number: 53 }), { postMerge: '# Nothing here yet\n' })

  await openPr($)
  await clock.advance(POLL_MS)

  expect(w.submitted[0]!).toContain('Tidy up the checkout')
})

