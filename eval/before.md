# Agent accuracy: before.json

Scored on 17 December 2026 against seed/answer-labels.json. The assessments were saved in Jira space FL and exported at 2026-12-17T18:09:53.864Z.

## Scores

- Project assessments that agree with the answer key: **8 of 8**
- Precision on "counts toward the claim": **100%** (14 of the 14 work items the agent counted do count)
- Recall on "counts toward the claim": **100%** (the agent counted 14 of the 14 work items that count)

Precision and recall cover the 37 clear-cut work items; the 4 borderline ones are listed separately below. "unclear" and a missing assessment count as misses, and so does a missing work item label.

## Projects

| Ref | Jira | Project | Answer key | Agent | Agrees |
| --- | --- | --- | --- | --- | --- |
| P1 | FL-1 | Real-time transaction categorisation | matches | matches | yes |
| P2 | FL-10 | Forecasts for businesses with under 90 days of history | matches | matches | yes |
| P3 | FL-18 | Dashboard redesign 2025 | does not match | does not match | yes |
| P4 | FL-24 | Move to managed Kubernetes in London | does not match | does not match | yes |
| P5 | FL-30 | Scam payment warnings | matches | matches | yes |
| P6 | FL-35 | Import PDF bank statements | does not match | does not match | yes |
| P7 | FL-40 | Peer spending benchmarks that expose no one's data | matches | matches | yes |
| P8 | FL-46 | Fewer failed bank connections | does not match | does not match | yes |

## Clear-cut work items: counts toward the claim

| | Counts in the answer key | Doesn't count in the answer key |
| --- | --- | --- |
| The agent counts it | 14 | 0 |
| The agent doesn't count it, or gave no label | 0 | 23 |

## Borderline work items

- **P1-6 (FL-7)** Load test categorisation at 2,000 transactions a second: agent none, high confidence; answer key none.
  - Agent's reason: Routine performance testing after the uncertainty was resolved.
  - Answer key: Confirms latency at peak load. Counts if latency at scale was still unknown, but it reads as routine performance testing of a finished model.
- **P2-4 (FL-14)** Detect payroll cycles from transaction timing: agent direct, high confidence; answer key direct.
  - Agent's reason: Building a necessary component for the experimental pooling model.
  - Answer key: Feeds the uncertain pooling approach, but detecting pay cycles with a periodicity check may be routine for a competent data scientist.
- **P2-5 (FL-15)** Backtest final model on 300 customers before launch: agent none, high confidence; answer key none.
  - Agent's reason: Validation after the error target was proven; uncertainty was already resolved.
  - Answer key: Confirms the result before launch. Counts if the error target was still unproven, but reads as acceptance testing after the uncertainty was resolved.
- **P5-3 (FL-33)** Keep false warnings under 1% of payments: agent direct, medium confidence; answer key direct.
  - Agent's reason: Resolving the uncertainty of balancing detection vs false positives.
  - Answer key: Part of finding out whether the target is achievable, but threshold tuning on a working model may be routine.

## Misses

### Projects

None.

### Work items

None.
