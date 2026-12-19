# Studio frontend

Studio has one browser entry, four features and one packaged script. DSH supplies React.
Keep the plugin's runtime dependencies empty. Put build and test tools in devDependencies.

## Where a change belongs

| Path under `ui/` | Responsibility |
| --- | --- |
| `client.tsx` | Register the DSH slots, probe readiness and clean up styles and subscriptions. Keep this the only file at the root. |
| `app/` | Compose the four pages in `Studio.tsx`. Share the host snapshot, navigation and drawer actions through `context.ts`. |
| `features/collaboration/` | Live feed, orbit, replies, inspection and replay. Both views use the same scene and question drafts. |
| `features/tasks/` | Task list, filters, agent chain and task drawer. |
| `features/topology/` | Routes, model picker, Codex hooks, network and execution rules. |
| `features/insights/` | Usage aggregation, breakdowns and quota display. |
| `components/ui/` | Shared shadcn controls, icons, interaction primitives and their license. Keep `components.json` in sync. |
| `components/common/` | Studio components used across pages, such as status, session links and Markdown. |
| `graphics/` | Canvas drawing, render types and node styles shared by collaboration and topology. |
| `services/` | Host adapters, HTTP calls, SSE and quota queries. |
| `i18n/`, `lib/` | Interface copy, diagnostics, formatting and palette helpers. |
| `styles/` | Studio theme, shared layout and the prefixed Tailwind entry. |

## Adding a component

Start in the feature that uses it. For a new task filter, put the component in
`features/tasks/components/TaskFilter.tsx` and rules in `features/tasks/tasks.module.css`.
Extract state into `features/tasks/hooks/useTaskFilter.ts` only when needed.
Keep pure transformations close to the page, in a file like `model.ts` or `usage.ts`.
Move reusable code to a shared layer when a second feature needs it.

- Use PascalCase for React components, `useXxx.ts` for hooks under `hooks/`, and lower camel case for other TypeScript modules.
- Each page exposes its component and public types through its own `index.ts`. The app imports `@/features/tasks`. A feature imports its own private modules directly. Avoid importing the local index from those modules.
- A feature never imports another feature, even for types. Use the app context to navigate or open the task drawer. For example, the task list passes a workflow ID and agent key to `go`. Studio selects Collaboration and passes it the focus key.
- Lower layers never import pages. Shared controls have no Studio state. Common components may consume `app/context`. Services own requests and accept the caller's abort signal. The entry handles the initial readiness probe.
- `@/` resolves to `ui/`. Frontend and backend contracts live in the repository's `shared/`. Keep direct Node test imports relative with explicit extensions. Browser code cannot import `server/`.

## Styles and host isolation

Use existing controls and `dsb:` Tailwind utilities first. Keep page-specific CSS Modules
next to their owner. Import a module as a default binding and use direct properties
such as `styles.history`. Choose a unique lower camel case basename such as
`tasks.module.css`. Vite includes the basename and class in each scoped name.

Anchor selectors to a local class. For a child owned by another module, use a stable
attribute such as `[data-slot='input-group']` within that class. A bare class name
in the parent's CSS would belong to the parent module. Avoid global rules, CSS imports
between modules and selectors tied to generated names. Keep Preflight off, use the
Studio theme variables and leave DSH's DOM and styles untouched.

## Before opening a PR

1. Run `npm run check:ui` for directory, naming, dependency and local class checks.
   Run `node --test test/ui-architecture.test.mjs` when changing these rules.
2. Run `npm test` for both TypeScript builds and the unit suite.
3. Run `npm run test:studio` for offline headless interaction checks. Compare both themes and narrow layouts after CSS moves.
4. Run `npm run pack:release` and `npm run test:compat`. The client gzip target is 88 KiB and the hard limit is 96 KiB. CI runs the browser and DSH suites on the extracted package.
