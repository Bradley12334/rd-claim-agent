# Fernhill Labs sample data

Fictional sample data for the R&D Claim Agent demo (Codegeist 2026). Fernhill Labs Ltd, its people, products and numbers are invented. Nothing here is tax advice.

## Files

- `fernhill-labs.json`: what the seed script puts on the demo site. 8 projects (Jira epics), 41 issues with descriptions, comments and worklogs, and 6 Confluence pages (in Confluence storage format). Claim period: 1 January to 31 December 2025. Default hourly rate: £45 (an assumed figure for the demo).
- `answer-labels.json`: the right answers, for testing the agent. **Never put this on the demo site** or anywhere the agent can read it. It holds a verdict for each project, a label for each issue (`direct`, `indirect` or `none`), and a `borderline` flag on 4 issues.
- `key-map.json`: written by the seed script on evening 2. It maps each ref (P1, P1-3 and so on) to the Jira key it got.

## What the agent should get right

| Ref | Project | Right answer | Why it's a useful test |
| --- | --- | --- | --- |
| P1 | Real-time transaction categorisation | Qualifies | Strong evidence: design page states the uncertainty, three failed approaches |
| P2 | Forecasts for businesses with under 90 days of history | Qualifies | 8 hours fall in November 2024, outside the claim period |
| P3 | Dashboard redesign 2025 | Doesn't qualify | Trap: the brief has a "What we don't know" heading, but it's about which flow customers prefer |
| P4 | Move to managed Kubernetes in London | Doesn't qualify | Trap: every issue is labelled `rnd` by the team |
| P5 | Scam payment warnings | Qualifies | Thin evidence: no design page, results only in one comment |
| P6 | Import PDF bank statements | Doesn't qualify | Hard, but solved with existing tools; difficulty isn't uncertainty |
| P7 | Peer spending benchmarks that expose no one's data | Qualifies | 6 hours fall in January 2026, outside the claim period |
| P8 | Fewer failed bank connections | Doesn't qualify | Debugging, answer came from the provider |

Expected numbers with these labels: 888 hours inside the claim period, 474 of them counting toward the claim. Four projects qualify, so HMRC's 4 to 10 rule applies: describe at least 3 projects that together cover at least half the qualifying spend. The expected choice is P1, P2 and P7, covering 83%.

## Scoring

Score precision and recall on "counts toward the claim" (`direct` or `indirect`) over the 37 clear-cut issues: 14 count and 23 don't. List the 4 borderline issues separately with the agent's reasons; they are P1-6, P2-4, P2-5 and P5-3.

## Notes for the seed script

- Worklogs are always created as the person who owns the API token, so every hour will show as yours. The `Owner:` line at the end of each description says who did the work in the story.
- Jira sets each issue's created date to today. The claim period is worked out from worklog dates, which can be in the past.
- Every worklog date is a weekday.
