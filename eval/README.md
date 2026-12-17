# Accuracy check

`before.json` is the export from the Show saved assessments button on the Settings tab of the R&D claim page, made on 17 December 2026. It holds the agent's 8 saved assessments of the Fernhill Labs projects, with a label for each of their 41 work items. `before.md` is the report from:

```
node scripts/eval.mjs eval/before.json
```

The script scores the export against `seed/answer-labels.json` on a laptop, so the answer key never goes near the demo site.

## Result

- Project assessments that agree with the answer key: 8 of 8.
- On the 37 clear cut work items, precision and recall on "counts toward the claim" (direct or indirect) are both 100%: the agent counted 14 work items, and they are the 14 that count.
- The 4 borderline work items are listed in the report and left out of the scores. All 4 labels now match the answer key; on the agent's first pass, 2 of the 4 did.

## What to know when reading the numbers

- This is one run. The agent's prompt was not changed after scoring.
- Fernhill Labs is fictional and small: 8 projects and 41 work items, written for this demo. The answer key is our reading of HMRC's guidance, not professional advice.
- Two assessments are scored as saved after the team's review: categorisation (FL-1) and forecasting (FL-10). On its first pass the agent labelled two borderline work items as direct R&D: the load test at peak traffic (FL-7) and the backtest before launch (FL-15). Playing the finance lead in the demo, we rejected both assessments with a reason, and on its second look the agent labelled both none, as the answer key does. Its first pass labels on the clear cut work items were the same as now, so the scores above would be the same without the review.
- So the one pattern in the disagreements is final checks done after the uncertainty was resolved being counted as R&D. Both cases are borderline, and the team's review caught them, which is the job the review is there to do.
