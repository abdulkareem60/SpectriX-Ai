# SpectriX Ai: notes for Claude Code

AI-assisted surveillance and safety monitoring: camera → person detection and zone rules → incidents → operator console. Working branch: **`staging`** (integration); `main` is protected and behind.

## Where things live

| Need | File |
|---|---|
| Current status: features, branches, PRs, environments, blockers, next priorities | [docs/status.md](docs/status.md) |
| Decisions: approved, adopted in code, open | [docs/decisions.md](docs/decisions.md) |
| Start a session, check Git, verify, report | [docs/operating-guide.md](docs/operating-guide.md) |
| Feature definitions and acceptance criteria | [docs/requirements.md](docs/requirements.md) |
| Team, branches, PR rules, definition of done | [CONTRIBUTING.md](CONTRIBUTING.md) |
| Staging setup and free-plan limits | [docs/staging.md](docs/staging.md) |

`requirements.md` and `architecture.md` are partly out of date on status; `status.md` wins on status until they are fixed.

## Repository map

| Path | What |
|---|---|
| `backend/` | FastAPI API (Python 3.14), Docker image for Render, tests, staging scripts |
| `worker/` | Laptop vision worker `nigah_worker`: video sources, YOLO + ByteTrack, zone rule, publisher, accuracy evaluation |
| `live/` | Modal GPU runner + LiveKit session logic for browser cameras |
| `frontend/` | Next.js 16 console (Vercel). Read `frontend/AGENTS.md` before writing frontend code |
| `contracts/` | Shared JSON schemas (event, zone); change only by reviewed PR |
| `docs/` | Project docs; `docs/proposals/` holds design proposals |
| `research_notes/` | Phase 0 LiveKit trial. Findings, not requirements |
| `render.yaml`, `firebase.json`, `firestore.*`, `.github/workflows/` | Deploy and CI config |

## Communication

- Concise progress updates while working; a clear **Roman Urdu** final summary using the right technical terms.
- Answer the question actually asked. Do not widen scope silently; name any follow-up instead.
- Resolve routine, reversible matters without asking.
- Do not ask again about anything marked **Approved** in `docs/decisions.md`.
- For research, label each point: **verified finding**, **estimate**, **proposal**, or **owner-approved requirement**.

## Rules

- Never call work "done" without stating separately: **implemented**, **tested locally**, **tested with a real camera**, **pushed**, **deployed** (format in the operating guide).
- A green build or CI run never proves a real-camera feature works.
- Preserve existing work: no discarding, stashing, force-pushing or overwriting local changes without the owner's say-so.
- Never commit or print secrets (`.env`, service-account JSON, tokens, VAPID or worker keys), footage or model weights.
- No dependency installs, deploys, pushes or provider-setting changes unless the owner asks in that session.

## Keeping status accurate

After any change that affects a feature, branch, PR or environment:
1. Update the matching row in `docs/status.md`, with the commit and the date, and change the "Checked" line at the top.
2. Only write a status you have evidence for (commit, CI run, deployment status, dated test record). Otherwise write **unverified** or **no record**.
3. Mark a decision **Approved** in `docs/decisions.md` only with the owner's own explicit words, quoted, dated and sourced. Proposals, "Agreed" labels in docs, teammate reviews and working code are not approval. Mark replaced rows **Superseded**, never delete them.
4. When a command in the operating guide is confirmed for the first time, add it with the date.
