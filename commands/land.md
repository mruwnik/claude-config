---
description: Gate a branch before merging into integration, then merge and report what is and isn't live
argument-hint: [branch] [design doc path, if not already named]
---

Land a branch into `integration`. Stop at the first failing gate and report it — never merge past red.

Context from user: $ARGUMENTS

## Gates (in order)

1. **Matches the request.** Restate what was asked (from this conversation or the task). Diff the branch against its merge-base with `integration` and list anything asked-for but missing, and anything changed that wasn't asked for.
2. **Matches the design doc** — only the doc named in the request or conversation. Don't go hunting through `docs/`; most of it is not design. If none was named, say so and skip. On a mismatch the code is wrong, not the doc.
3. **Reviewed.** Has a `/review-loop` run on this branch's current tip? If not, run it now (it commits its fixes), then re-check gate 1.
4. **CI will be green** — on the *merged* tree, not the branch. Merge with `--no-commit` (or in a scratch worktree) and run exactly what this repo's `.github/workflows/*.yml` run, plus any gates the repo's AGENTS.md / CONVENTIONS.md name (e.g. `CONTRACT_STRICT=1` contract tests when service-client code changed). Run in the foreground. Rules:
   - Never edit lint/type config to pass — a config hunk is a ruling for Dan.
   - No "known failure" carve-outs. A red test gets fixed, or flagged to Dan as possibly testing nothing — don't decide that alone.
   - Confirm imports resolve to the tree under test, not another checkout.
5. **Hygiene.** Nothing staged under `docs/` or local data files (CSV/JSON exports) unless asked. The main checkout's uncommitted files don't overlap the merge; if they do, ask before stash/merge/pop.
6. **Other repos.** Does this change need a counterpart in a sibling repo (koseki, ops-server), a regenerated artifact (scope manifest, wire shapes), or a reseed? List them; don't silently skip.

## Merge

Commit the merge. Don't push. Don't rebuild a bundle per-branch if the repo says one rebuild per batch.

## Clean up

Only once the branch tip is in `integration`:
- If the branch is checked out in a worktree that isn't this session's cwd, `git worktree remove <path>` — no `--force`; if it refuses, report the dirty files instead.
- `git branch -d <branch>` — never `-D`.
- If Claude created the branch (`worktree-agent-*` or an agent work branch) and it was pushed, `git push origin --delete <branch>`. Leave Dan's and others' remote branches alone.

## Report

| repo | branch | tip in integration? | pushed? | bundle rebuilt? | restart needed (which)? | reseed/migration? | counterpart pending? | cleaned up? |

Then: anything awaiting Dan's ruling. If a restart is needed, say so and wait for his go-ahead. If UI changed, offer a click-through after the restart.
