# workbench-app

Angular 21, zoneless, signals.

## Commands

| | |
|---|---|
| dev / build | `npm start` (port 4200, `/api` goes to the server by `proxy.conf.js`) / `npm run build` |
| all tests | `npx ng test --watch=false` (Vitest) |
| one test | `npx ng test --watch=false --include="src/app/shared/util/date.spec.ts"` |
| lint | `npm run lint` |

## Structure

One folder per module under `src/app/`, plus `core/` (shell, menu, API) and `shared/` (UI kit, pipes, utilities).

| Folder | Holds |
|---|---|
| `data-access/` | `*.api.ts` (HTTP only, returns `Observable`) and `*.store.ts` (state in signals, exposed read-only) |
| `models/`, `domain/` | Types; pure functions |
| `pages/` | Components with a route: they read the stores |
| `components/` | Pieces of the pages |
| `index.ts` | The module's public API |

## Rules

1. **A module imports another only through its `index.ts`**, and only where `MODULES` in `eslint.config.js` allows it. If something is missing, export it from the `index.ts`
   instead of reaching inside.
2. **`shared/` knows neither `core` nor any module.** Modules do not import `@core/layout`; what a page puts in the top bar goes
   through `@core/navigation/topbar`.
3. **No dependency cycles** between modules. To open a screen of a module you cannot import, navigate to its route (`tasks` opens a conversation with
   `/organizer/task/:issueId`).
4. **Only `*.api.ts` uses `HttpClient`.** State that is shared or kept between screens lives in a store; a component may call an api directly only for a
   one-off request whose result nobody else needs.
5. Components are standalone with OnPush, use `inject()`, `input()`/`output()`, signals and `@if`/`@for`. No NgModules, `*ngIf` or `BehaviorSubject` for state.
6. List stores extend `ResourceStore` (`shared/util/resource-store.ts`).
7. Look in `shared/ui` before creating a control. UI kit components use attribute selectors on native elements (`button[app-button]`). Colors and spacing
   come from `src/styles/_tokens.scss`.

ESLint checks rules 1 and 2, and that nobody leaves its module with a relative path. The rest is up to you, including the cycles when you edit `MODULES`.

## Known deviations

None known today. If you find one that you cannot fix in your change, add it here with its file and the rule it breaks, so nobody copies it.

## Adding a module

The folder with its `index.ts`, its alias in `tsconfig.json`, a lazy route in `app.routes.ts`, its nav registered with `provideNavItem` in `app.config.ts`, and
its line in `MODULES` of `eslint.config.js`.
