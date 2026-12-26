# Operating guide (Claude Code sessions)

Windows PowerShell 5.1, from the repository root `E:\spectriX-Ai`. Every command in a code block below was run in this checkout on 2026-12-26 and worked. Commands that need dependencies not yet installed here are linked, not copied (see "Not yet confirmed here").

## 1. Start a session

1. Read [CLAUDE.md](../CLAUDE.md), then [status.md](status.md) and [decisions.md](decisions.md).
2. Check Git state (section 2) before changing anything.
3. If a status in `status.md` looks older than the latest `staging` commit, say so before relying on it.

## 2. Check Git and GitHub state

```powershell
git fetch origin --prune
```
```powershell
git status -sb
```
```powershell
git log --oneline -1
```
Commits ahead and behind `origin/staging` (first number: local commits not on the remote; second: remote commits not here):
```powershell
git rev-list --left-right --count HEAD...origin/staging
```
Remote branches with work not yet in `staging`:
```powershell
git branch -r --no-merged origin/staging
```
Open PRs and their review state:
```powershell
gh pr list --state open --json number,title,headRefName,baseRefName,reviewDecision
```
Latest CI runs on `staging`:
```powershell
gh run list --branch staging --limit 4
```
Checks and Vercel deployment statuses for the checked-out commit:
```powershell
gh api "repos/{owner}/{repo}/commits/$(git rev-parse HEAD)/check-runs" --jq '.check_runs[] | .name + \" \" + .conclusion'
```
```powershell
gh api "repos/{owner}/{repo}/commits/$(git rev-parse HEAD)/status" --jq '.state, (.statuses[] | .context + \" \" + .state)'
```

Local changes are never discarded, stashed or overwritten without the owner's say-so. `.env` files and keys stay out of Git ([.gitignore](../.gitignore)).

## 3. Verify a change

Run what matches the files you touched, and record what you ran.

| Area | Check | Confirmed here? |
|---|---|---|
| `live/` session logic | `py -3.14 live\test_session.py` (no packages needed; prints "all session checks passed") | **Yes** |
| `backend/` | Unit/API and emulator tests: [README → Test](../README.md#test) | No: needs `backend\.venv`; emulator tests also need Java 21 (not installed) |
| `worker/` | [worker/README → Tests](../worker/README.md#tests) | No: needs `worker\.venv` |
| `frontend/` | `npm run lint`, `npx tsc --noEmit`, `npm run build`: [frontend/README → Checks](../frontend/README.md#checks) | No: needs `npm ci` (Node 24 is installed) |
| Any PR | CI: Backend CI and Worker CI run on PRs that touch their paths. Nothing runs CI for `frontend/` or `live/` | GitHub |
| Real-camera behaviour | Only a recorded session with people in front of a real camera counts. Use the test plans in [staging.md](staging.md#each-testing-session) and [the proposal §5](proposals/member-accounts.md#5-test-with-two-browsers-on-the-same-login) | Manual |

Installing dependencies, deploying, pushing and changing provider settings need the owner's explicit request.

When a command here is confirmed for the first time, move it into a code block above and date it.

## 4. Report results

Every report that calls work "done" states these separately:

| | Say |
|---|---|
| **Implemented** | What changed, which files, which commit (or "uncommitted") |
| **Tested locally** | Exact commands and their results; what was **not** run and why |
| **Tested with a real camera** | Date, device, what happened, or "not tested" |
| **Pushed** | Branch and commit on `origin`, or "not pushed" |
| **Deployed** | Environment, commit and how it was checked, or "not deployed" / "unverified" |

Then update [status.md](status.md) if any of these changed, and [decisions.md](decisions.md) if the owner decided something. Final summary to the owner: Roman Urdu, concise, with professional terms ([CLAUDE.md](../CLAUDE.md#communication)).
