# workbench-runner

Plain Node 22+ program, no framework or runtime dependencies. It runs on the user's machine, asks the server for work and executes the agents. `README.md`
documents its configuration.

## Commands

| | |
|---|---|
| build and start | `npm run build && npm start` |
| check the setup | `npm run check` |
| all tests | `npm test` (builds, then `node --test`) |
| one test | `npm run build && node --test --test-name-pattern="name" dist/jobs.test.js` (they run on compiled output) |
| format | `npm run format` (there is no lint) |

Tests use real `git` on local repositories and a fake `claude` from `test-support/`.

## Structure

`worker.ts` (loop) → `jobs.ts` (one function per job kind) → `claude.ts` (`claude -p`), with `workspace.ts` and `git.ts` for clones and worktrees,
`environment.ts` for each project's services and `verify.ts` for the check before publishing. `types.ts` mirrors what the server sends.

It is not hexagonal: one file per responsibility. Flow decisions (what comes next, retries, which agent) belong to the server, not here.

## Constraints every change must keep

- Only the runner pushes, and only the execution's branch.
- The local config is the ceiling for agent tools: it overrides what the server asks for.
- With `config.agent` set, the agent runs as a separate system user without SSH keys or token. The runner must **never execute anything with its own
  permissions inside agent-writable folders**; commits come back as a `git bundle` (`../docs/plan-terminal-libre.md`).
- What goes to the server's log passes through `scrub`.
- `runner.config.json` holds the token: do not print it or commit it.
