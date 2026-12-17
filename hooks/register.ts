import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { WatchedPr } from '../types'

/** How often each open PR is checked. */
export const POLL_MS = 3 * 60 * 1000

const PR_URL = /https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/

// Kept with the conversation, so a resume keeps watching what it watched.
// Change the tag when WatchedPr's fields change.
const watched = atom({ plugin: 'merge-watch', key: 'watched' } as const, [], {
  shape: 'watched-1',
})

export type PrView = {
  state: 'OPEN' | 'MERGED' | 'CLOSED'
  mergedAt: string | null
  number?: number
  title?: string
  baseRefName?: string
  headRefName?: string
}

/** The PR a line of text names, if any. */
export function parsePrUrl(text: string): Omit<WatchedPr, 'cwd' | 'addedAt'> | undefined {
  const m = PR_URL.exec(text)
  if (!m) return undefined
  const [url, owner, repo, num] = m
  return { url: url!, repo: `${owner}/${repo}`, number: Number(num) }
}

function statusText(list: readonly WatchedPr[]): string | undefined {
  if (list.length === 0) return undefined
  return `watching ${list.map(pr => `#${pr.number}`).join(', ')}`
}

async function setWatched(
  $: EngineInterface,
  change: (list: WatchedPr[]) => WatchedPr[],
): Promise<WatchedPr[]> {
  const next = await update($, watched, list => change([...list]), {
    lasts: 'transcript',
  })
  $.ui.status(statusText(next))
  return next
}

async function addPr($: EngineInterface, found: Omit<WatchedPr, 'cwd' | 'addedAt'>) {
  const cwd = await $.session.cwd()
  const now = await $.clock.now()
  let isNew = false
  await setWatched($, list => {
    if (list.some(pr => pr.url === found.url)) return list
    isNew = true
    return [...list, { ...found, cwd, addedAt: now }]
  })
  return isNew
}

async function view($: EngineInterface, pr: WatchedPr): Promise<PrView | undefined> {
  try {
    const ran = await $.process.run(
      ['gh', 'pr', 'view', pr.url, '--json', 'state,mergedAt,number,title,baseRefName,headRefName'],
      { cwd: pr.cwd, timeoutMs: 30_000 },
    )
    if (ran.exitCode !== 0) return undefined
    const parsed = JSON.parse(ran.stdout) as PrView
    return typeof parsed.state === 'string' ? parsed : undefined
  } catch {
    // gh missing, offline, or a bad answer: try again next time.
    return undefined
  }
}

/** Runs a command in a checkout; undefined when it can't run at all. */
async function sh($: EngineInterface, argv: string[], cwd: string, timeoutMs = 30_000) {
  try {
    return await $.process.run(argv, { cwd, timeoutMs })
  } catch {
    return undefined
  }
}

/** The repository's default branch, as GitHub names it; `main` when gh can't say. */
async function defaultBranch($: EngineInterface, pr: WatchedPr): Promise<string> {
  const ran = await sh($, ['gh', 'repo', 'view', pr.repo, '--json', 'defaultBranchRef', '-q', '.defaultBranchRef.name'], pr.cwd)
  const name = ran?.exitCode === 0 ? ran.stdout.trim() : ''
  return /^[\w./-]+$/.test(name) ? name : 'main'
}

/** Where a repository keeps its own post-merge steps, relative to its checkout. */
export const POST_MERGE_FILE = '.claude/post-merge.md'

/** One step from a repository's post-merge file. */
export type Step = { mode: 'auto' | 'ask'; text: string }

/**
 * The steps a post-merge file lists: each list item (`-`, `*` or `1.`) outside code
 * fences and HTML comments. `[auto]` runs without asking; `[ask]`, or no mark, asks first.
 */
export function parseSteps(markdown: string): Step[] {
  const steps: Step[] = []
  let inFence = false
  const text = markdown.replace(/<!--[\s\S]*?-->/g, '')
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const item = /^\s*(?:[-*+]|\d+[.)])\s+(.+)$/.exec(line)
    if (!item) continue
    const tagged = /^\[(auto|ask)\]\s*(.*)$/i.exec(item[1]!.trim())
    const mode = tagged?.[1]?.toLowerCase() === 'auto' ? 'auto' : 'ask'
    const body = (tagged ? tagged[2]! : item[1]!).trim()
    if (body !== '') steps.push({ mode, text: body })
  }
  return steps
}

/** Fills `{base}`, `{head}`, `{default}`, `{number}`, `{url}` and `{repo}` in a step. */
export function fill(text: string, vars: Record<string, string>): string {
  return text.replace(/\{(base|head|default|number|url|repo)\}/g, (all, key: string) => vars[key] ?? all)
}

/** The checkout's own post-merge steps, or undefined when it has no such file or it lists none. */
async function readSteps($: EngineInterface, pr: WatchedPr): Promise<Step[] | undefined> {
  try {
    const steps = parseSteps(await $.fs.read(`${pr.cwd}/${POST_MERGE_FILE}`))
    return steps.length > 0 ? steps : undefined
  } catch {
    return undefined
  }
}

export function mergedPrompt(pr: WatchedPr, v: PrView, main: string, steps?: Step[]): string {
  const when = v.mergedAt ?? 'just now'
  const base = v.baseRefName ?? 'the base branch'
  const head = v.headRefName ?? 'the feature branch'
  const title = v.title ? ` "${v.title}"` : ''
  const intro = `merge-watch: PR #${pr.number}${title} in ${pr.repo} was merged at ${when} (${pr.url}), \`${head}\` into \`${base}\`.`

  if (steps) {
    const vars = { base, head, default: main, number: String(pr.number), url: pr.url, repo: pr.repo }
    return [
      intro,
      '',
      `This repository's post-merge steps, from \`${POST_MERGE_FILE}\` in ${pr.cwd}:`,
      ...steps.map((s, i) => `${i + 1}. [${s.mode}] ${fill(s.text, vars)}`),
      '',
      'How to run them:',
      '- First, if the working tree has uncommitted changes, stop and tell me instead of running any step.',
      '- Go in order. Do [auto] steps on your own and say in a line what each did.',
      '- At each [ask] step, ask me and wait for my answer before doing it or anything after it; if I say no, skip it and go on.',
      '- Treat a step as [ask], whatever its mark, if it would push, deploy, release, publish, merge, or delete anything outside this checkout.',
      '- Delete local branches only with `git branch -d`, never `-D`; if git refuses (for example after a squash merge), say so and leave the branch.',
      '- If a step fails, stop and tell me what failed rather than working around it.',
      `- Unless a step says otherwise, end with the checkout on \`${main}\`, the default branch, up to date with GitHub.`,
    ].join('\n')
  }

  return [
    intro,
    '',
    `Tidy up the checkout at ${pr.cwd}:`,
    `1. If the working tree has uncommitted changes, stop and tell me instead of switching branches.`,
    `2. Switch to \`${base}\` and run \`git pull --ff-only\`.`,
    `3. Delete the local branch \`${head}\` with \`git branch -d\` (never \`-D\`). If git refuses (for example after a squash merge), say so and leave it.`,
    `4. Say whether this project has its own release step (look in its CLAUDE.md and package.json, e.g. \`npm run release\`), and ask me whether to run it. (This repository has no \`${POST_MERGE_FILE}\`; one would list its steps.)`,
    `5. End with the checkout on \`${main}\`, the default branch, up to date with GitHub${base === main ? ' (step 2 already did this)' : `: switch to it and run \`git pull --ff-only\``}. If a pull can't reach GitHub, say so rather than leave the checkout on another branch.`,
    '',
    'Do not release, push or merge anything on your own.',
  ].join('\n')
}

/**
 * Puts a checkout back on its default branch after a PR closed without merging, when no
 * other watched PR is open there. Leaves a dirty tree where it is. Says what it did in a toast.
 */
export async function backToMain($: EngineInterface, pr: WatchedPr): Promise<void> {
  const main = await defaultBranch($, pr)
  const status = await sh($, ['git', 'status', '--porcelain'], pr.cwd)
  if (!status || status.exitCode !== 0) return
  if (status.stdout.trim() !== '') {
    $.ui.toast(`merge-watch: uncommitted changes in ${pr.cwd}; staying on this branch instead of switching to ${main}`)
    return
  }
  const head = await sh($, ['git', 'rev-parse', '--abbrev-ref', 'HEAD'], pr.cwd)
  if (head?.exitCode === 0 && head.stdout.trim() !== main) {
    const switched = await sh($, ['git', 'switch', main], pr.cwd)
    if (!switched || switched.exitCode !== 0) {
      $.ui.toast(`merge-watch: couldn't switch to ${main} in ${pr.cwd}`)
      return
    }
  }
  const pulled = await sh($, ['git', 'pull', '--ff-only'], pr.cwd, 60_000)
  $.ui.toast(
    pulled?.exitCode === 0
      ? `merge-watch: back on ${main}, up to date`
      : `merge-watch: back on ${main}, but git pull failed; it may be behind GitHub`,
  )
}

let isPolling = false

/** Checks every watched PR once; merged and closed ones leave the list. */
export async function poll($: EngineInterface, only?: string): Promise<void> {
  if (isPolling) return
  isPolling = true
  try {
    const list = await read($, watched)
    for (const pr of list) {
      if (only !== undefined && pr.url !== only) continue
      const v = await view($, pr)
      if (!v || v.state === 'OPEN') continue

      const left = await setWatched($, l => l.filter(one => one.url !== pr.url))
      if (v.state === 'MERGED') {
        $.ui.toast(`PR #${pr.number} merged`)
        const steps = await readSteps($, pr)
        await $.prompt.submit({ text: mergedPrompt(pr, v, await defaultBranch($, pr), steps) })
      } else {
        $.ui.toast(`PR #${pr.number} was closed without merging; no longer watching it`)
        // Done with this checkout once nothing else open is watched there: end on main.
        if (!left.some(one => one.cwd === pr.cwd)) await backToMain($, pr)
      }
    }
  } finally {
    isPolling = false
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'merge-watch',
      description: 'Watch a pull request and tidy up when it merges (no URL: list; "stop <url|#n>": unwatch)',
      argumentHint: '[<pr-url> | stop <pr-url|#n>]',
    })
    $.ui.status(statusText(await read($, watched)))
    $.clock.every(POLL_MS, () => poll($))
    return next(e)
  })

  // A PR this session opens: `gh pr create` prints its URL.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny !== undefined || ran.isError === true) return ran
    if (!/\bgh\s+pr\s+create\b/.test(e.command)) return ran
    const found = parsePrUrl(`${ran.result.stdout}\n${ran.result.stderr}`)
    if (found && (await addPr($, found))) {
      $.ui.toast(`merge-watch: watching #${found.number}`)
    }
    return ran
  }).catch(($, e, next) => next(e)) // watching only: never stands in a call's way

  on('command.run', { command: 'merge-watch' }, async ($, e) => {
    const args = e.args.trim()
    const list = await read($, watched)

    if (args === '') {
      if (list.length === 0) return { text: 'merge-watch: not watching any pull request.' }
      return {
        text: ['merge-watch is watching:', ...list.map(pr => `  #${pr.number} ${pr.url}`)].join('\n'),
      }
    }

    const stop = /^stop\s+(.+)$/.exec(args)
    if (stop) {
      const target = stop[1]!.trim()
      const hit = list.find(pr => pr.url === target || `#${pr.number}` === target)
      if (!hit) return { text: `merge-watch: not watching ${target}.` }
      await setWatched($, l => l.filter(pr => pr.url !== hit.url))
      return { text: `merge-watch: stopped watching #${hit.number}.` }
    }

    const found = parsePrUrl(args)
    if (!found) return { text: 'merge-watch: give a GitHub pull request URL, like https://github.com/owner/repo/pull/53.' }
    const isNew = await addPr($, found)
    $.clock.after(0, () => poll($, found.url))
    return {
      text: isNew
        ? `merge-watch: watching #${found.number}; checking every ${POLL_MS / 60000} minutes.`
        : `merge-watch: already watching #${found.number}.`,
    }
  })
}
