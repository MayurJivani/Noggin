# Handoff

## 2026-12-25 pass (branch `swarm/2026-12-25`)

Done:

- Dependencies at latest: Astro 7.5, React 19.3, Tailwind 4.3.5, Vite 8.4, ws 8.23, motion 15 and postgres 4 (both majors pass the build and the full suite, Postgres tests included). Docker base images on `node:26-alpine` (current LTS). `npm audit` is clean; the new `overrides.svgo` entry is explained in the README.
- Security: room-code guessing throttled per address (socket, `/api/lobby`, `/api/survey`, wrong controller keys), anti-framing and nosniff headers on pages, controller key compared in constant time, lifeline type checked against own keys. Tests for each in `tests/relay.test.js` and `tests/game.test.js`.
- Bugs: concurrent resumes of one saved room no longer build two live rooms. The Postgres integration suite was failing 5 tests because the starter pool seeded into it; `NOGGIN_SEED=0` now skips the seed and the suite sets it.

Not done in this pass (ran out of budget, nothing half-written):

- UI polish with before/after screenshots.
- New features from the Later list (team chat, typed answers judged by the host, multiple choice). PLAN.md says multiple choice should be decided as wanted before it is built.
- Expanding `server/seed/*.json` (1746 questions now) and a near-duplicate check across files.
- Seeding performance: about 1700 lookups on every boot (25 s on a fresh database). The `shortcut:` note in `server/community.js` already names the fix.

For the owner:

- Check the Caddy `common` snippet on Jinx does not send a conflicting `X-Frame-Options` (the relay now sends `SAMEORIGIN`).
- A script CSP needs Astro's inline hydration scripts hashed; left for a deliberate change.

| What failed | Fix |
| :--- | :--- |
| `npm install` asked for package versions the registry did not list | Stale npm metadata cache; install with `--cache /tmp/<dir>` and delete it after |
| Community tests failed on a clean database | Starter pool seeded during the run; `NOGGIN_SEED=0` in the test env |

Next session prompt: "Noggin: continue HANDOFF.md 'Not done' list on a new branch, starting with screenshots at 390px and 1280px."
