# Architecture

[← README](../README.md)

## Layers

| Layer | Location | Responsibility |
|---|---|---|
| Curriculum | `src/data/` | Courses, credits, dependencies, grid layout, fictional student |
| Domain | `src/domain/` | Pure rules: graph, credits, grade average, planning, validation, contracts |
| State | `src/state/` | Store, autosave, undo; interface state kept separate |
| Sync | `src/sync/` | Decision rules (`logic.ts`) and their execution (`CloudSync.tsx`) |
| Interface | `src/pages/`, `src/components/`, `src/ui/` | Pages, grid, menus, themes, motion |
| Database | `supabase/` | Optional schema, write guard, history, tests |

## What happens in one edit

```mermaid
sequenceDiagram
  actor U as User
  participant S as Store
  participant C as Contract
  participant L as Browser storage
  participant D as Database (optional)
  U->>S: Sets a final grade
  S->>S: Reducer computes the next state
  S->>C: Compares the result with the allowed effects
  C-->>S: Accepts, or rejects the whole change
  S->>L: Saves state and pending difference together
  opt Sync configured and online
    L->>D: Sends state, base revision and declared difference
    D->>D: Recomputes the difference
    D-->>L: Saved, conflict or refused
  end
```

## Academic planning flow

```mermaid
flowchart LR
  R["Academic record"] --> A["Availability<br/>per course"]
  R --> K["Credits and hours<br/>per requirement"]
  R --> P["Critical path"]
  A --> S["Suggestions"]
  P --> S
  K --> M["Required pace"]
  S --> PL["Semester plan"]
  M --> PL
  PL --> SIM["Scenario simulator"]
  SIM -- "only if applied" --> R
```

## Decisions and trade-offs

| Decision | Benefit | Cost |
|---|---|---|
| One versioned document per user | Backup, history and sync share a format | Not suited to analytics or collaborative editing |
| Local-first | Fast opening, full offline use | The client must handle conflicts and recovery |
| Pure domain functions | Randomized testing without a browser | Explicit wiring to the interface |
| Difference logic in TypeScript and SQL | The database can disagree with a faulty client | Two implementations to keep equal, enforced by tests |
| Hand-written service worker | Full control over updates | More responsibility than a library |
| Hand-placed grid | Matches the map students already know | A new curriculum needs its own layout |

## Demo and cloud modes

`scripts/seed-source.ts` selects the initial student at build time:

| Mode | When | Content |
|---|---|---|
| `demo` | No cloud variables | Fictional student |
| `empty` | Cloud configured | Nothing; data comes from the account |
| `fixture` | Automated tests | Fixed test data |

This edition runs the same academic engine and interface as the app in daily use, with a separate storage prefix and a fictional student. It has no connection to that app's account, database or hosting.

## Known debt

`src/sync/CloudSync.tsx` and `src/state/store.tsx` are large and concentrate several responsibilities. There is no linter and code coverage is not measured. Code comments are in Portuguese.
