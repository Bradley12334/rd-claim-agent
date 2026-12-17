# R&D Claim Agent

R&D Claim Agent helps a UK software team prepare an R&D tax relief claim from the evidence it already keeps in Jira and Confluence. It totals hours, runs simple checks, and has a Rovo agent compare each project's evidence with HMRC's published guidance, while the team and its adviser make every decision.

## Install

Use the installation link on the Devpost page. It installs the app in Jira. If your site has Confluence, connect the app to it too, so it can read linked pages and write the form draft. The agent needs Rovo.

To deploy your own copy with the Forge CLI, run `forge login`, `npm install`, `forge register`, `forge deploy` and `forge install` here.

## Use it without Rovo

In a Jira space, open **R&D claim** (it may be under More). Each epic is one project.

1. **Settings**: save the claim period and a default hourly rate. Until you save a period, the page uses the 12 months up to today.
2. **Projects**: hours in the claim period for each epic and its work items, linked Confluence pages, and simple text checks for a named uncertainty, a failed approach and hours outside the period. The checks decide nothing.
3. **Costs**: staff costs for approved projects, and **Create form draft**, which writes a Confluence page quoting the team's own words under the six headings of HMRC's Additional Information Form. No AI writes it.

Costs and the form draft need assessments from the agent, so without Rovo they stay empty.

## Use it with Rovo

In Rovo chat, pick **R&D Claim Agent** and name the space, for example "Which projects did we work on in FL?". Ask it to compare an epic's evidence with HMRC's guidance and, if you agree, to save the assessment. Then approve or reject it on the Projects tab.

## Load the Fernhill Labs sample data

1. Create a Jira space and a Confluence space, both with the key FL.
2. Put your site, email and API token in a file called .env in this folder:

```
ATLASSIAN_SITE=https://your-site.atlassian.net
ATLASSIAN_EMAIL=you@example.com
ATLASSIAN_API_TOKEN=your API token
```

3. With Node 22 or later, run `node scripts/seed.mjs --dry-run`, then `node scripts/seed.mjs`. It makes 8 epics, 41 work items with comments and worklogs, and 6 Confluence pages. If it stops, fix the problem and run it again: it picks up where it stopped.
4. On the Settings tab, save 1 January to 31 December 2025 and a rate of 45, because the sample hours are all in 2025.

## How well the agent did

I ran the agent once over the 8 Fernhill projects and scored it against my answer key, with no prompt tuning (see `eval/`).

* 8 of 8 project assessments agree with the answer key.
* On the 37 clear cut work items, precision and recall are both 100% (14 of 14 each).
* 4 borderline work items are scored apart: all 4 match now, 2 only after the review on the Projects tab rejected the first assessment and the agent looked again.

One run on a small dataset I wrote myself is a sanity check, not a benchmark.

## Data

Settings and assessments stay in Forge storage on Atlassian's side, with account IDs but no names. The app calls nothing outside Atlassian and reads Jira and Confluence as the person using it, so nobody sees more than they already can.

## Please note

Fernhill Labs is fictional. The answer labels are my reading of HMRC's guidance. Nothing here is tax advice: a qualified person must review any claim before it is filed.
