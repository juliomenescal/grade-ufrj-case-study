# Case study

[← README](../README.md)

How a question about my own degree became a graph problem, and what it took to trust the answer.

## The need

I study Electronics and Computer Engineering at UFRJ. My progress was spread across a transcript, an academic advising report (BOA), a static course map and separate rules for mandatory courses, three kinds of electives and complementary activities.

Each document described part of my situation. None told me what to take next, or which course was really holding back my graduation.

## Seeing the degree as a graph

Prerequisites already form a structure: some courses open many others, and some chains cannot be shortened. Modeling the 46 mandatory courses as a directed acyclic graph, with 39 prerequisites and 1 corequisite, turned vague questions into computable ones.

| Question | Computation |
|---|---|
| What can I take next semester? | Direct requirements of each course |
| What does this course unlock? | Traversal of its dependents |
| How many semesters do I still need, at least? | Critical path |
| What if I fail one course? | The same algorithm on a copy of the record |

Credits needed their own model. The catalog has 203 courses, and a surplus in one category never hides a deficit in another.

![Excerpt of the curriculum graph](media/professional/curriculum-graph@2x.png)

## A plausible number that was wrong

An early version of the critical path counted requirements that were already satisfied, so it overestimated the remaining time. Nothing looked broken: the number was plausible.

The lesson was that this result needed a second, independent answer. The current test plays the degree forward, semester by semester, without using the graph algorithm. Both must agree in 300 randomized records, each with and without assumed approval.

## One failed course

In my experience, Sistemas Lineares I (Linear Systems I) is the main bottleneck of the program. The model lets me examine that structurally: no other mandatory course directly unlocks as many courses. It opens 5 directly and 14 in total, and it sits on the longest chain of the curriculum.

The demo student is taking it in the 6th semester and wants to finish in the 10th.

| Scenario | Minimum remaining | Target |
|---|---:|---|
| Current courses are passed | 4 semesters | Fits the known prerequisites |
| Sistemas Lineares I is failed | 5 semesters | Does not fit |

![Critical path before and after a simulated failure](media/professional/critical-path@2x.png)

The app presents this as a lower bound. It does not know about course offerings, timetables or seats, so the real time can only be longer. You can reproduce it in the [live demo](https://grade-ufrj-public-demo.vercel.app), under *Planejamento*.

## Not losing an academic record

I use the app on a computer and on an iPhone, sometimes without a connection. That raised a different kind of problem: a small bug could silently change years of grades.

- Changes are saved locally first, and sync is optional.
- Each action declares what it may change. Anything beyond that is rejected.
- When two devices diverge, the app shows the difference and asks.
- The database recomputes each change instead of trusting the client.
- A new version of the app is used only after all of its files have been downloaded.

## Designing for daily use

The grid follows the course map that students already know, with states, dependencies and zoom added to it. On a phone, the first tap highlights dependencies and the second opens details, because there is no hover. Motion is optional and respects the system preference.

## Results and limits

- 486 domain, sync and database tests, and 354 browser tests, pass locally and in GitHub Actions.
- The public edition runs entirely in the browser, with a fictional student whose average is computed from 32 results.
- It models one curriculum. Six dependencies still need confirmation, and elective prerequisites are not modeled.
- It has not been tested with a screen reader or on a physical Android device.

## Read more

[Architecture](architecture.md) · [Algorithms and academic model](algorithms.md) · [Reliability](reliability.md) · [Optional cloud sync](cloud-sync.md)
