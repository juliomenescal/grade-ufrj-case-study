# Grade UFRJ

**Graph-based academic planning and progress tracking.**

[![CI](https://github.com/juliomenescal/grade-ufrj-case-study/actions/workflows/ci.yml/badge.svg)](https://github.com/juliomenescal/grade-ufrj-case-study/actions/workflows/ci.yml)

An interactive academic planning system featuring graph-based curriculum modeling, prerequisite analysis, critical path estimation, progress tracking, and offline-first functionality.

[Live Demo](https://grade-ufrj-public-demo.vercel.app) · [Case Study](docs/case-study.md) · [Architecture](docs/architecture.md) · [Video (MP4)](https://github.com/juliomenescal/grade-ufrj-case-study/raw/main/docs/media/video/grade-ufrj-demo.mp4) · [Leia em português](README.pt-BR.md)

### [Live Interactive Demo](https://grade-ufrj-public-demo.vercel.app)

Open it and start planning: no sign-up, a fictional student already filled in, and changes that stay in your own browser.

![Grade UFRJ on desktop and mobile: curriculum grid with highlighted prerequisites, and academic progress](docs/media/professional/hero-github@2x.png)

*Real screens of the app. All student data in this repository is fictional.*

| | |
|---|---|
| **Problem** | Degree requirements spread across documents that do not answer planning questions |
| **Approach** | Model the curriculum as a dependency graph and compute on it |
| **Scale** | 203 courses modeled, 46 of them connected in the mandatory graph |
| **Verification** | Critical path checked against an independent simulation in 300 randomized scenarios; 486 domain and database tests, 354 browser tests |
| **Status** | In real use by its author; this repository is the public, self-contained edition |

> Independent student project, not an official UFRJ product. The interface is in Portuguese, the language of the curriculum it models.

## Motivation

Planning my degree at the Federal University of Rio de Janeiro (UFRJ) meant cross-checking a transcript, an academic advising report (BOA), a static course map and several separate requirements: mandatory courses, three kinds of electives and complementary activities.

Each document answered part of *where am I?* None answered *what should I take next?* or *which course is actually delaying my graduation?* I designed Grade UFRJ to bring that information together and turn it into something I could plan with.

## Demo video

[![Watch the demo: Grade UFRJ on desktop and mobile](docs/media/professional/video-thumbnail.png)](https://github.com/juliomenescal/grade-ufrj-case-study/raw/main/docs/media/video/grade-ufrj-demo.mp4)

[Watch or download the video](https://github.com/juliomenescal/grade-ufrj-case-study/raw/main/docs/media/video/grade-ufrj-demo.mp4) (MP4, 90 seconds, 13.3 MB, no sound). Real interactions with the production build and the fictional student: dependencies, zoom, planning, a simulated failure in Sistemas Lineares I that moves the critical path from 4 to 5 semesters, electives, activities, grade average, themes and mobile.

## Try the demo

**In the browser:** [grade-ufrj-public-demo.vercel.app](https://grade-ufrj-public-demo.vercel.app). It is built from this repository, with no account, no backend and no external requests at run time.

**On your computer:**

```bash
npm ci
npm run dev        # http://localhost:5183
```

The app opens with a fictional student in the 6th of 10 semesters, with a CR of 7.9 computed from 32 graded results. (*CR*, or *CRA*, is the Brazilian credit-weighted grade average, on a **0 to 10** scale. It is not a 4.0-scale GPA.) A one-minute tour:

1. **Minha Grade** (My Grid): hover over `EEL350` (Sistemas Lineares I), or tap it on a phone, to see what it depends on and unlocks.
2. **Planejamento** (Planning): the critical path card shows a minimum of 4 more semesters, assuming current courses are passed. That is exactly what is left before the target.
3. In the scenario simulator, mark `EEL350` as failed. The minimum becomes 5 and the target turns **incompatible**. Choose 11 semesters and it fits again.
4. **Configurações** (Settings): *Recomeçar* restores the original student (type `RESTAURAR` to confirm).

![Animated preview: dependencies light up, a simulated failure moves the minimum from 4 to 5 semesters, and the theme changes](docs/media/video/grade-ufrj-preview.webp)

Changes stay in your browser. To run the installable, offline version locally, use the production build: `npm run build`, then `npm run preview`. To open it on a phone in the same network, use `npm run dev -- --host`.

## Key features

| Area | What it does |
|---|---|
| Interactive grid | 46 mandatory courses, dependency arrows, automatic and pinch zoom |
| Planning | Semester-by-semester plan, workload warnings, blocked-course reasons, suggestions |
| Simulation | Failures, target dates and moved courses, without touching saved data |
| Electives | 157 catalogued electives, three categories, credit caps and surplus rules |
| Progress | Credits, hours, grade average (CR) history and requirements by category |
| Activities | Complementary hours, separating completed from officially recognized |

| Planning | Electives |
|---|---|
| ![Planning page](docs/media/screenshots/desktop-planning-dark.png) | ![Electives page](docs/media/screenshots/desktop-electives-dark.png) |

| Progress | Complementary activities |
|---|---|
| ![Progress page with grade average history](docs/media/screenshots/desktop-progress-light.png) | ![Activities page](docs/media/screenshots/desktop-activities-light.png) |

## Curriculum graph

Mandatory courses are vertices of a directed acyclic graph. A **prerequisite** must be completed in an earlier semester (weight 1). A **corequisite** may be taken in the same one (weight 0).

![Excerpt of the curriculum graph, with the longest pending chain highlighted](docs/media/professional/curriculum-graph@2x.png)

The complete graph has 46 vertices, 39 prerequisites and 1 corequisite. From an empty transcript, its longest chain takes 7 semesters.

## Critical path estimation

*Given the known prerequisites, what is the smallest number of semesters still needed?* The answer is a theoretical lower bound, not a graduation forecast.

For each pending course *v*, *s(v)* is the number of semesters that must finish before it can start:

$$s(v)=\max\Big(0,\ \max_{u \in pre(v),\ u\ pending}(s(u)+1),\ \max_{u \in co(v)} s(u)\Big) \qquad T=\max_{v\ pending}(s(v)+1)$$

```mermaid
flowchart LR
  A["Student record"] --> B["Drop completed<br/>courses"] --> C["Topological<br/>order (Kahn)"] --> D["Forward pass:<br/>earliest semester"] --> E["Backward pass:<br/>longest chain"] --> F["Critical courses<br/>and minimum T"]
```

![Assuming Sistemas Lineares I is passed, the minimum is 4 semesters; if it is failed, the minimum is 5 and the target no longer fits the known prerequisites](docs/media/professional/critical-path@2x.png)

I chose **Sistemas Lineares I** (Linear Systems I) as the example because, in my experience, it is the main bottleneck of the program. The graph shows why it matters: it directly unlocks 5 courses, more than any other mandatory course, and 14 in total. It also sits on the longest chain of the curriculum. Among the six courses the demo student is taking, it is the only one whose failure extends the minimum time.

The topological order and both dynamic-programming passes visit each course and dependency a constant number of times, **O(V + E)**. The complete routine also lists everything each course unlocks, which makes it **O(V · (V + E))**. With 46 courses, that is negligible. The code is in [`src/domain/graph.ts`](src/domain/graph.ts).

An early version counted requirements that were already satisfied and overestimated the remaining time. The number looked plausible. The current test plays the degree forward semester by semester, without using the graph algorithm, and compares both answers across [300 randomized scenarios](src/domain/graph.test.ts).

Each result depends on a stated hypothesis: current courses passed, or specific ones failed in the simulator. *T* covers mandatory courses only and ignores workload, course offerings, timetables, seats and electives, so the real time can be longer. Details in [docs/algorithms.md](docs/algorithms.md).

## Architecture

![Software architecture: interface, state, academic engine, local persistence and optional sync](docs/media/professional/architecture@2x.png)

Everything on the left runs in the demo. The academic rules are pure TypeScript functions with no interface dependency, which is what makes them testable at scale. More in [docs/architecture.md](docs/architecture.md).

## Technical highlights

- **Two independent answers to the same question.** The critical path algorithm and a simulation must agree.
- **Actions have contracts.** Each user action declares the exact records it may change; anything else is rejected. Tests inject defects into randomized histories to prove they are caught.
- **Conflicts are a decision, not an accident.** When two devices diverge, the app shows the difference and asks.
- **The database does not trust the client.** It recomputes the difference and accepts a write only if it matches what was declared.
- **Exact grade average.** Weighted sums use integer hundredths, following the university's published rule.

## Offline-first

Data lives in the browser. After the **production build** has been opened once with a connection, the app opens offline and local planning, editing and simulation keep working. The development server does not register the service worker, so it does not behave like the installed PWA. The service worker opens from cache, and a new version replaces the old one only after all of its files have been downloaded. See [docs/reliability.md](docs/reliability.md).

Sync is **off by default** and, when configured, needs a connection; changes made offline wait in the browser. To try it with your own project, see [docs/cloud-sync.md](docs/cloud-sync.md).

## User experience

| Dark | Light | Mobile |
|---|---|---|
| ![Dark theme](docs/media/screenshots/desktop-grid-dark.png) | ![Light theme](docs/media/screenshots/desktop-grid-light.png) | <img src="docs/media/screenshots/mobile-grid-dark.png" alt="Mobile grid" width="200"> |

- **Touch is not hover:** the first tap highlights dependencies, the second opens details.
- **Zoom keeps its place:** the point under your fingers stays put, and a manual zoom is never overridden.
- **Installable** as a PWA, with safe-area support for iPhone.
- **Optional motion:** cursor spotlight, hover lift and the Aurora Wave background respect *reduce motion*.
- Keyboard navigation, focus management and dependency arrows with at least 3:1 contrast.

## Technology

React 18 · TypeScript (strict) · Vite · Tailwind CSS 4 · PostgreSQL / Supabase · Vitest · PGlite · Playwright

Four runtime dependencies. Charts, grid and service worker are written for this project.

## Getting started

Requires Node.js 22 or later.

| Command | Purpose |
|---|---|
| `npm run dev` | Development server with the demo student |
| `npm run build` | Type check and production build |
| `npm run preview` | Serve the build at `http://localhost:4183` |
| `npm test` | Domain, sync and database tests |
| `npm run test:e2e` | Browser tests (first run: `npx playwright install chromium`; set `E2E_PORT` if port 4273 is taken) |
| `npm run verify:build` | Build plus PWA, security-policy and data checks |
| `npm run check:public` | Scan for secrets and local paths |

## Testing

| Suite | Result | Covers |
|---|---:|---|
| Domain, sync and database | **486 of 486** | Academic rules, contracts, validation, SQL on an embedded PostgreSQL |
| Browser (Chromium) | **354 passed, 1 not applicable** | Interface, cross-page consistency, offline use, updates, accounts, conflicts, layouts |

Results of one complete local run on Windows with Node 22, from a clean install, on December 29, 2026. Automatic retries are off, so every pass is a first-attempt pass. The case that does not apply requires WebKit.

Cloud scenarios use a fake server; no test reaches a real backend. One suite recomputes the demo student's CR, credits and hours directly from the data file and compares them with every page. Code coverage is not measured.

## Performance

| Metric | Value | Context |
|---|---:|---|
| JavaScript, demo build | 135.98 kB gzip | This repository, production build |
| CSS | 14.40 kB gzip | This repository, production build |
| Largest Contentful Paint, first visit | 2.184 s | This repository, emulated phone |
| Cumulative Layout Shift | 0 | This repository, emulated phone |

The last two come from a single local run with an emulated 390×844 screen and a CPU artificially slowed 4×. They are lab values, not field data and not measurements from a physical phone.

An earlier optimization was measured on the **version in daily use**, not on this repository:

| Script time per zoom step (Dec 2026) | Before | After |
|---|---:|---:|
| Desktop | 2.8 ms | 0.9 ms |
| Emulated phone, 4× slower CPU | 6.2 ms | 2.0 ms |

The gain came from keeping the grid from re-rendering while it scales. Script time fell; 95th-percentile frame time did not. `scripts/bench.mjs` and `scripts/perf.mjs` measure your own build.

## Limitations

- Models **one curriculum** (Electronics and Computer Engineering, 2012/1). Another degree requires new data and layout.
- The critical path is a lower bound over known dependencies, not a graduation guarantee.
- Six dependencies were read from the course map and still need confirmation; the interface marks them.
- Elective prerequisites are not modeled.
- With several tabs open, a choice made in an outdated tab may not be applied, without a warning.
- Sync needs your own Supabase project. This edition does not include the author's data, account or hosting setup.
- No formal accessibility or security certification. Not tested with a screen reader or on a physical Android device.
- Designed for personal use; not load-tested.

## Development approach

Grade UFRJ is conceived, developed and maintained by **[Julio Cesar Menescal](https://github.com/juliomenescal)**, an Electronics and Computer Engineering student at UFRJ. I identified the problem, modeled the academic rules, set the technical direction, made the product and design decisions, and evaluated and refined each version in daily use on desktop and iPhone.

AI coding assistants supported implementation and code review; results were checked through automated tests and real use.

This repository starts with a clean history because the original one is tied to my personal academic records.

## Copyright and data

**© 2026 Julio Cesar Menescal. All rights reserved.**

The source code is public so that it can be read and evaluated, as part of a professional portfolio. No license is granted for commercial use, redistribution or derivative works beyond what GitHub's Terms of Service allow, so this is not open source software. To use any part of it, please ask first.

This covers only the author's own work:

- **Third-party packages** keep their own licenses (React and Supabase JS: MIT; Lucide: ISC; others in `package-lock.json`).
- **Curriculum data** (course codes, names, credits and hours) describes a UFRJ program and comes from academic documents. No rights over it are claimed.
- **The UFRJ name and the Minerva symbol** belong to the university. No rights over them are claimed or granted here.

This is an independent student project. No affiliation, endorsement or official authorization by UFRJ is implied.
