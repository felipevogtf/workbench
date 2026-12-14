# workbench-server

NestJS 11, TypeORM, Postgres, **hexagonal architecture**. `README.md` is the untouched Nest starter; the explanations are in `docs/architecture/`.

## Commands

| | |
|---|---|
| dev / build | `npm run start:dev` / `npm run build` |
| all tests | `npm test` |
| one test | `npx jest src/executions/application/executions.service.spec.ts -t "name"` |
| lint, only checking | `npx eslint "src/**/*.ts"` (`npm run lint` applies `--fix` to the whole project) |

## Layers

One folder per module under `src/`. Dependencies point inwards: `infrastructure → application → domain`.

| Layer | Holds | May import |
|---|---|---|
| `domain/` | `entities/`, `ports/` (interface + `Symbol` token), pure rules. No `async` work, no decorators | Its own `domain/` and the pure parts of `@core` (`domain`, `text`, `attachments`) |
| `application/` | Use cases (`*.service.ts`): orchestrate ports | Its own `domain/` and `application/`, `@nestjs/common`, `ConfigService`, pure helpers of `@core` |
| `infrastructure/` | `persistence` (`*.orm-entity.ts`), `repositories`, `clients`, `adapters`, `http`, `scheduling` | Everything in its module; other modules **only from `adapters/`** |
| `dto/` | Input validation for controllers | `class-validator`, `class-transformer`, types of its own module |

`<name>.module.ts` binds each token to its implementation.

## Rules

1. **`domain/` is pure.** No TypeORM, Axios, Nest, file system or HTTP.
2. **A use case depends on ports, never on a concrete client, repository or adapter**, including the ones in `@core` (such as `SlackApiClient`).
3. **Controllers and schedulers call use cases**, never ports, repositories or clients.
4. **Business decisions live in entities and use cases.** A repository only persists and an adapter only translates: neither triggers side effects that its
   port does not announce.
5. **Entities** have a private constructor, `create…` (validates a new one) and `reconstruct` (rebuilds from the database). State changes through methods that
   protect the invariants, not by assigning from outside.
6. **Rule errors are `DomainError`** (`notFound`, `conflict` or plain for validation). `core/http/domain-error.filter.ts` maps them to 404/409/400. Nest HTTP
   exceptions do not appear in `domain/` or `application/`.
7. **Between modules:** declare the port you need in your own `domain/ports`, implement it in `infrastructure/adapters/*-gateway.adapter.ts`, and there call
   the other module's facade (`TasksFacade`, `ProjectsFacade`) or exported service. Never import another module's `domain/` from a use case, nor its
   `infrastructure/` from anywhere.
8. **`core/` knows no module** (only its specs do, to compare contracts). What two modules share and belongs to neither goes there.

`eslint.config.mjs` enforces the boundaries between layers and modules (rules 2, 3 and 7, and TypeORM in rule 1) for every module in `MODULES`. The other rules
are not checked by any tool: review them yourself.

Good examples to copy: `projects/` (small and complete) and `issue-transfer/` (a use case over three
other modules, through gateways).

## Known deviations

None known today. If you find one that you cannot fix in your change, add it here with its file and the rule it breaks, so nobody copies it.

## Adding things

- **Module:** the folder, its import in `app.module.ts`, its alias in **both** `tsconfig.json` and the Jest `moduleNameMapper` of `package.json`, and its name
  in `MODULES` of `eslint.config.mjs`.
- **Controller, service or port:** register it in the module. An unregistered controller gives no error; its routes just do not exist.
- **Tests:** next to the file (`*.spec.ts`). Use cases are tested with fakes of their ports, without a database.

## Database

`synchronize: false`. Migrations live in `src/database/migrations` (`npm run migration:generate -- src/database/migrations/Name`, then `migration:run`).
Production applies them on server start. Never edit a migration that is already on `main`: add another one.

Agent prompts and tool permissions are **data, seeded and changed by migrations** (e.g. `…-TaskChatAwsTool.ts`), so changing an agent's default behaviour
usually means a new migration, not only a code edit.

## Server-side agents

PR review, planner and chats run CLIs through `ai-agents/infrastructure/adapters` (Claude, Copilot and Antigravity behind `agent-runner-router.adapter.ts`).
They only read.
