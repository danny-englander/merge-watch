# merge-watch

A Claude Code mod that follows a pull request from the moment a session opens it to the moment you merge it on GitHub, then starts a turn in that session to run the repository's own post-merge steps: switch back to `main`, delete the branch, run an npm script, ask about a release or a deploy.

## How the pieces fit

| Stage | What handles it |
| --- | --- |
| PR opened | merge-watch sees `gh pr create` in a Bash call and starts watching the URL it printed. A toast says `merge-watch: watching #53`; the status line shows `watching #53`. |
| CI failures, merge conflicts, review comments | The desktop app's PR monitor with **Auto-fix** on (`mcp__ccd_pr__set_monitor`, `auto_fix: true`). It wakes the session with `<ci-monitor-event>` messages. It does **not** report merges, which is why this mod exists. |
| Merged on GitHub | merge-watch checks every 3 minutes with `gh pr view`. On a merge it starts a turn with the repository's post-merge steps (below). |
| Closed without merging | A toast, no turn. If nothing else is watched in that checkout, it switches back to the default branch and pulls, unless there are uncommitted changes. |

The list of watched PRs is kept with the conversation, so resuming a session keeps watching.

## Per-repository steps: `.claude/post-merge.md`

Put a `.claude/post-merge.md` in a repository to say what happens there after a merge. Every list item is a step, run in order. Headings, prose, HTML comments and code blocks are ignored.

```markdown
# After a pull request merges

- [auto] Switch to `{default}` and run `git pull --ff-only`.
- [auto] Delete the local branch `{head}` with `git branch -d`.
- [auto] If `package-lock.json` changed, run `npm ci`.
- [ask] Run `npm run release -- --dry-run`, show me the result, then ask before `npm run release`.
- [ask] Deploy with `netlify deploy --prod`.
```

- `[auto]` steps run without asking; Claude says in a line what each did.
- `[ask]` steps, and steps with no mark, wait for your yes. Nothing after them runs until you answer; a no skips that step.
- Whatever its mark, a step that would push, deploy, release, publish, merge, or delete anything outside the checkout is asked first.
- Branches are only deleted with `git branch -d`, never `-D`.
- If the working tree has uncommitted changes, nothing runs: Claude tells you instead.
- If a step fails, Claude stops and says what failed.
- Unless a step says otherwise, the turn ends with the checkout on the default branch, up to date.

A template to copy is in [examples/post-merge.md](examples/post-merge.md).

Placeholders filled in for each PR: `{head}` (the merged branch), `{base}` (the branch it merged into), `{default}` (the repository's default branch), `{number}`, `{url}`, `{repo}`.

The file is read from the checkout when the merge is noticed. A repository without it, or whose file lists no steps, gets the built-in tidy-up: pull the base branch, `git branch -d` the feature branch, ask about any release step it finds in `CLAUDE.md` or `package.json`, end on the default branch.

## Requirements

- Claude Code 2.1.275 or later (the CLI or the desktop app's Code tab).
- Pull requests on GitHub, with [`gh`](https://cli.github.com) installed and signed in.
- A PR is watched when the session opens it with `gh pr create`, or when you add it with `/merge-watch <url>`. A PR opened on github.com isn't picked up on its own.
- Auto-fix (CI, conflicts, review comments) is a feature of the Claude desktop app, not of this mod. In the terminal you get the merge watching and post-merge steps.

## Install

In Claude Code:

```
/plugin install merge-watch --marketplace danny-englander/merge-watch
```

It applies to every project. Start a new session to load it.

### From a local copy

To run it from a clone instead (for example while changing it), add the folder to `CLAUDE_CODE_PLUGIN_DIRS` under `env` in `~/.claude/settings.json`:

```json
{
  "env": {
    "CLAUDE_CODE_PLUGIN_DIRS": "/Users/you/Projects/merge-watch"
  }
}
```

Use an absolute path, and separate several folders with `:`. For one terminal session only: `claude --plugin-dir /path/to/merge-watch`. Don't load it both ways at once.

## Commands

- `/merge-watch <pr-url>`: watch a PR the session didn't open (checked right away, then every 3 minutes).
- `/merge-watch`: list what is being watched.
- `/merge-watch stop <pr-url|#n>`: stop watching one.

## Development

```bash
claude plugin validate .
claude plugin test .
```

`tsc -p .` type-checks once the engine has loaded the mod and written its types to `.claude-plugin/types/`.

## License

MIT. See [LICENSE](LICENSE).
