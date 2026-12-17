# After a pull request merges

Copy this file to `.claude/post-merge.md` in your repository and change the steps to fit it. The merge-watch Claude Code mod reads it when a pull request in that repository is merged on GitHub, and starts a turn that works through the list below in order.

Every list item below is a step. `[auto]` steps run without asking; `[ask]` steps, and any without a mark, wait for a yes first. `{head}` is the merged branch, `{base}` the branch it merged into, `{default}` the default branch, `{number}` and `{url}` the pull request.

## Steps

- [auto] Switch to `{default}` and run `git pull --ff-only`.
- [auto] Delete the local branch `{head}` with `git branch -d`, then run `git fetch --prune` to drop remote-tracking branches that are gone.
- [auto] If `package-lock.json` changed in the merge, run `npm ci`.
- [auto] Run `npm test` and say whether it passed.
- [ask] Run `npm run release -- --dry-run` and show what it would publish.
- [ask] After I've seen the dry run, run `npm run release`.
- [ask] Delete the remote branch `{head}` on GitHub (`git push origin --delete {head}`), unless GitHub already removed it.

<!--
More ideas:
- [ask] Deploy to production with `netlify deploy --prod`.
- [auto] Run `npm run build` to check that `{default}` still builds.
- [auto] Close the local dev server if one is running for `{head}`.
-->
