# CLAUDE.md

Guidance for Claude Code in this repository. This file holds what applies everywhere; each project has its own `CLAUDE.md` with its architecture and
commands. **Read the one of the project you are about to change before planning**, even if you have not opened any of its files yet.

## Overview

A private, single-user workbench (tasks, Plane sync, time tracking, PR review with AI, AI task executions). There is **no login**: security is the network
(production listens only on the Tailscale IP).

Three independent npm projects, no root `package.json`; run commands inside each folder:

| Project | What it is | Guide |
|---|---|---|
| `workbench-server` | NestJS 11, TypeORM, Postgres. Hexagonal | `workbench-server/CLAUDE.md` |
| `workbench-app` | Angular 21, zoneless, signals | `workbench-app/CLAUDE.md` |
| `workbench-runner` | Plain Node 22+ program that executes the AI agents' jobs on the user's machine | `workbench-runner/CLAUDE.md` |

Server + app with Docker: `docker compose up -d --build` from `deploy/dev` (needs `workbench-server/.env`; Postgres is not part of the compose). Production is
described in `deploy/prod/README.md`.

## Keeping the architecture

The rules in each project's guide are requirements, not descriptions. Existing code that breaks them is a mistake, not a precedent to copy.

- **New code** always follows them.
- **You find a violation in code your task already changes:** fix it in the same change if the fix stays inside that module and does not alter behaviour.
- **You find one anywhere else, or fixing it is bigger than the task:** leave it and report it at the end (file, line, rule, suggested fix).
- Never get past a boundary by disabling an ESLint rule, loosening its config or switching to a relative import.
- When you fix one of the "Known deviations" of a guide, delete it from that list.

## Conventions

- Code comments, UI text and docs are in Spanish; identifiers and server error messages in English.
- Commit messages are Conventional Commits in English (`feat(executions): …`, `fix(runner): …`).
- Before calling a change done, run the tests, lint and build of every project you touched and say what you could not run.
- Never kill Node by image name (`taskkill /IM node.exe`): it takes down the user's other processes. Kill by PID.

## Things that cross projects

- **The HTTP API has no `/api` prefix;** the dev proxy and nginx strip it.
- **Constants duplicated by hand** between server and app (label colors, agent modules/providers/tools, issue priorities):
  `workbench-server/src/core/contract-drift.spec.ts` fails if they diverge. Run the server tests after touching them on either side.
- **"Project" means two things:** in `projects` it is a **repository** with its recipe and environment (the app calls it `RepoProject`); the Plane/local ticket container is
  `task-project` in the `tasks` module. See `docs/proyectos.md`.
- **Executions:** the server decides what happens next and opens the PR; the runner only executes. The runner always initiates: it long-polls
  `POST runner/jobs/claim` with its token, sends heartbeats (the reply says which jobs to stop), streams logs and posts results
  (`executions/infrastructure/http/runner-api.controller.ts`). Server-side agents can also send it commands (`runner/commands/claim`, used for AWS).
  A change to a job's payload or result touches both sides and must tolerate a runner that has not been updated yet.

## Design docs

`docs/` holds one plan per feature, many with a status section saying what is built and how it deviated. Check the relevant one before changing executions, the
runner, projects or the organizer, and update its status when the change alters it. Some plans are proposals that are not built yet.

Do not add devcontainers or other setup files to the team repositories the workbench operates on; per-project setup is configured in the workbench app.
