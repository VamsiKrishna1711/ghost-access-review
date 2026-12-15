<!-- LOVABLE:BEGIN -->

> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `get_connector_setup_url` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.

<!-- LOVABLE:END -->

## Ghost Access rules

- Domain logic lives in `src/lib/ghost/*` as pure TypeScript (no React, no three.js, no storage) so it stays unit-testable; only `store.ts` touches browser storage.
- Cases are never stored: always rebuild them from the event log with `buildCases`. Why: the ledger is event-sourced and append-only.
- Every ledger write goes through `appendEvent` (validates the whole log). Never edit or delete a single event.
- Risk weights and thresholds are named constants in `risk.ts` (`RULES`); learning thresholds in `learning.ts` (`LEARNING`). Change values there and update `src/test/`.
- A hard expiry must stay "recommend_removal" in three places: `learning.ts`, the reflect prompt, and `remoteAdvice` on the server. Keep all three.
- Hindsight is called only from `src/lib/hindsight.server.ts`, through `memory-service.server.ts`, whose `authorize()` guard runs first and fails closed. Never add a server function that reaches Hindsight without it. Why: no unguarded paid endpoint.
- Server functions return typed `{ ok: false, code, message }` failures for provider errors; never return or log the API key.
- Routes are `ssr: false` because all state is in browser storage; `useSyncExternalStore` server snapshots must not touch `window`.
- three.js is imported only by `GhostScene.tsx`, lazy-loaded from `GhostStage.tsx`. Node chips are DOM buttons in fixed side rails owned by `GhostStage` (never moved by the scene); the scene only re-aims one SVG leader line per node. Why: moving labels clipped and overlapped. Do not use drei `<Html>` (React 19 unmount errors).
- Fonts are self-hosted in `src/assets/fonts` with `@font-face` in `src/styles.css`. Why: package CSS imports resolved font URLs wrongly.
- Tests: `bunx vitest run --maxWorkers=2`.
- Cached cloud data is read only through `freshness.ts`: AI advice via `freshAdvice` (keyed to ledger fingerprint, review date, bank), sync marks via `docSyncFor`/`useDocSync` (keyed to bank and content hash). Never read `sync.advice` or `sync.docs` directly in UI. Why: stale advice or confirmations must never be shown.
- Cloud calls and what is kept from their answers live in `sync-actions.ts` (server fn injected); late answers are discarded there. Hooks only wrap them.
- `createStore` never hides a failed save: ledger health is shown by `StorageWarning` (header and case drawer), and an unreadable saved ledger is only replaced by `overwriteUnreadableLedger` after the user confirms.
- Two ledgers, two storage keys: `demoStore` and `pilotStore` in `store.ts`, behind one `ledgerStore` facade chosen by `getMode()`. A pilot ledger is the one with `state.source`. `replaceLedger`/`resetLedger` and cloud sync state act on the demo only; the pilot changes only via `applyPilot` (needs `replace: true` to overwrite) and `deletePilot`. Why: the pilot holds real data and must never mix with the demo or reach the cloud.
- Every cloud action in `sync-actions.ts` returns early when `getMode() === "pilot"`; UI reads sync through `useSyncState`/`getSyncView`, which report "off" in a pilot. Never call a server function from pilot UI.
- CSV reading and writing live in `csv.ts`; all exported CSV goes through `toCsv` (formula-safe). Report figures come only from `buildReport` in `report.ts`; money is summed in paise and is only ever a value from the uploaded file.
- Key names are read only in `readHindsightConfig`: alias `Hindsight` works only without `HINDSIGHT_API_KEY` and only with `OFFICIAL_BASE_URL`. Why: never send it to a custom server. Redact upstream text before logging.
- `getMemoryStatus` is POST, no-store, never cached. Why: a new secret must show on the next check.
- "Prove the memory" reads only `buildProof`/`remoteProof` (`proof.ts`); demo only, never in a pilot.
- Multi-request runs in `sync-actions.ts` use `startRun()`: check `before()` each request and `after()` each answer (opt-out, pilot, bank), and mark only documents whose hash is still live. Why: a late answer must never change newer state.
