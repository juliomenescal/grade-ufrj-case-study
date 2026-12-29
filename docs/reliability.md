# Reliability

[← README](../README.md)

The app edits an academic history offline, on more than one device. These are the failures it was designed for.

| Failure | Principle |
|---|---|
| No connection | Save locally first; send later |
| Two devices edit | Every write states the revision it started from; divergence becomes a question |
| A bug changes unrelated data | Each action has a contract with its maximum effect |
| Outdated or faulty client | The database recomputes the difference and may refuse |
| Unreadable local data | Read-only mode; never replaced by an empty record |
| Invalid backup file | Rejected as a whole, without silent repair |
| Interrupted app update | A version is used only when completely downloaded |

## Local persistence and sync

```mermaid
flowchart LR
  E["Edit"] --> L[("Browser storage:<br/>state + pending difference")]
  L --> Q{"Sync configured<br/>and online?"}
  Q -- no --> L
  Q -- yes --> R{"Cloud still at the<br/>revision I started from?"}
  R -- yes --> G{"Database:<br/>declared = actual?"}
  R -- no --> A["User chooses,<br/>seeing what changes"]
  G -- yes --> S["New revision<br/>and history entry"]
  G -- no --> N["Refused;<br/>nothing written"]
```

The left side runs in the demo. Everything after *Sync configured* requires [your own project](cloud-sync.md) and is exercised here by automated tests.

## App updates

The service worker is registered only by the **production build** (`npm run build`, then `npm run preview`), and needs one complete visit with a connection. `npm run dev` does not install it. Remote sync always needs a connection; local edits do not.

Each build stamps the service worker with a version and its exact file list. A new version installs into its own cache, and any failed download discards it. Open pages keep the version they started with; the next opening uses the new one.

A lesson from production: fixing only the new worker does not protect an update, because the **old** worker is the one running when the update arrives. The original app needed an intermediate release that replaced just the worker. `e2e/atualizacao.spec.ts` reproduces that transition.

## How it is tested

- **Randomized histories:** real actions are applied to generated records, with fixed seeds so failures repeat.
- **Injected defects:** the suite corrupts valid results and requires the contract to notice.
- **Real SQL:** migrations run on an embedded PostgreSQL, including permissions and rollback.
- **Controlled networks:** responses are delayed, lost or reordered.
- **No automatic retries:** a browser test that fails once is reported as a failure. Each run uses its own ports and folders, so two runs can coexist (`E2E_PORT`).

## Known limits

- With several tabs open, a choice made in an outdated tab may not be applied, without a warning.
- Closing the page while a new service worker is activating makes the next opening slower. In a repeated local experiment in Chromium it took about 0.6 to 0.9 s, against about 0.03 s after activation had finished. The app opened in every one of 117 attempts.
- An app-update test used to time out rarely (1 of 42 isolated runs) because it closed the page inside that window. This is the probable cause, not a proven one: the experiment reproduced the delay but not a delay above the 5 s limit. The test now waits for activation, and a separate test covers closing in the middle of it.
- App updates were tested in Chromium only.
