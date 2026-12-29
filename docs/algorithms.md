# Algorithms and academic model

[← README](../README.md)

## Critical path

**Input.** A directed acyclic graph of mandatory courses, with prerequisites (weight 1) and corequisites (weight 0), plus the student's record.

**Output.** A theoretical lower bound: the minimum number of remaining semesters allowed by the known dependencies, one chain that proves it, and every course that cannot be delayed without extending it.

1. **Remove what is done.** Completed courses have weight 0 and end the chain. Courses in progress also count as done when approval is assumed.
2. **Order** the courses with Kahn's algorithm, which also detects cycles.
3. **Forward pass:** earliest start *s(v)* of each course.
4. **Backward pass:** longest chain *t(v)* starting at each course.
5. A pending course is **critical** when *s(v) + t(v) ≥ T* and *T > 1*.

### Cost

| Step | Structure | Cost |
|---|---|---|
| Topological order | In-degree table and array used as a queue | O(V + E) edge and vertex visits (see note) |
| Forward and backward passes (dynamic programming) | One table entry per course | O(V + E) |
| Everything each course unlocks | One depth-first traversal per course, with a stack and a set | O(V · (V + E)) |
| Ranking of pending courses | Comparison sort | O(V log V) |
| **Complete routine** | | **O(V · (V + E))** |

Dependencies are stored as adjacency lists in both directions; the list of dependents is built once, when the app loads.

Note: the queue uses `Array.shift()`, which JavaScript does not guarantee to be constant-time. In the worst case it adds O(V²), which stays within the total. With V = 46 and E = 40, none of this is noticeable, so the simpler code was kept.

### What the number means

| Concept | In the app |
|---|---|
| Current record | Completed, enrolled and failed courses as registered |
| Approval hypothesis | By default, courses in progress are assumed to be passed |
| Simulated failure | The user marks courses as failed; the record itself does not change |
| Not modeled | Course offerings, timetables, seats, workload limits, elective prerequisites, individual academic decisions |

"Compatible" means that the target is not ruled out by the known prerequisites. It does not promise graduation on that date: any unmodeled restriction can only add time.

### Worked example: the demo student

`EEL420` (Circuitos Elétricos I) was failed once and is being retaken in the 7th semester. The target is the 10th.

| Scenario | Longest chain | Minimum | Semesters left |
|---|---|---:|---:|
| Assumes current courses are passed | EEL410 → EEL515 → EEL615 | 3 | 3 |
| Simulates failing EEL420 again | EEL420 → EEL410 → EEL515 → EEL615 | 4 | 3 |

There is no slack: a second failure makes the target incompatible with the known prerequisites.

### Verification

`graph.test.ts` contains a simulator that never looks at the algorithm. Each semester it takes every course whose direct requirements are met, until the degree is complete. In 300 random records, each with and without assumed approval (600 comparisons), the test checks:

- the number of semesters;
- the earliest semester of every pending course;
- whether the displayed chain really occupies that many semesters.

## Course availability

Each course is classified for the semester in which it is planned.

| State | Meaning |
|---|---|
| Completed | Already approved |
| Available | Requirements met |
| Conditional | Depends on courses in progress or planned earlier |
| Blocked | A requirement is missing; the reason is shown |
| Not verified | Elective without documented prerequisites |

## Credits

For each category *k* with *a* approved and *r* required credits:

$$effective = \sum_k \min(a_k, r_k)$$

Surplus in one category never hides a deficit in another. Each elective counts toward a single requirement. Complementary hours are tracked separately and never converted into credits.

## Grade average (CR / CRA)

The *Coeficiente de Rendimento* is the Brazilian credit-weighted average on a 0 to 10 scale. It should not be read as, or converted directly to, a North American 4.0 GPA.

$$CRA = \frac{\sum grade_i \cdot credits_i}{\sum credits_i}$$

The sum covers every graded attempt, including failures, following UFRJ's CEG Resolution 15/1971. Grades are added as integer hundredths, so record order never changes the result. A result without a grade is not treated as zero: the value is shown as estimated.

## Suggestions and simulation

Suggestions are a **deterministic greedy ordering**: longest chain first, then number of unlocked courses. The simulator applies hypothetical results to a copy of the record.

There is no machine learning or automatic schedule optimization in this project.
