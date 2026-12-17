/**
 * Front end for the "R&D claim" project page, built with UI Kit.
 *
 * UI Kit only renders components from @forge/react (no <div> or <p>), and
 * all data comes from the backend resolver in src/index.js through invoke():
 *
 *   getProjectsOverview  one row per epic in this Jira space: hours in the
 *                        claim period, linked Confluence pages, work items,
 *                        the agent's saved assessment, the team's decision
 *                        and the rule-based checks
 *   decideAssessment     saves Approve or Reject for one epic's assessment
 *   getCosts             the Costs tab: hours, cost range and the projects
 *                        HMRC's form must describe
 *   createFormDraft      the Costs tab's Create form draft button: a
 *                        Confluence page quoting the team's records under
 *                        HMRC's six headings
 *   getSettings          the Settings tab's saved values, with defaults
 *   saveSettings         saves the Settings tab
 *   exportAssessments    the Settings tab's Show saved assessments button:
 *                        every saved assessment as JSON, to score on your
 *                        own computer with scripts/eval.mjs
 *
 * The page has four tabs: Projects, Costs, Settings and About. The resolver
 * reads Jira as the person looking at the page, so they only see epics they
 * can see in Jira. Who approved, rejected or saved settings is worked out by
 * the resolver from Forge's context, never sent from here.
 *
 * Costs and the form draft are run by fixed rules when a person presses a
 * button here. The Rovo agent has no part in them.
 */
import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  DatePicker,
  DynamicTable,
  ErrorMessage,
  Heading,
  HelperMessage,
  Icon,
  Inline,
  Label,
  Link,
  List,
  ListItem,
  LoadingButton,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  SectionMessage,
  Stack,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  TextArea,
  Textfield,
  User,
  UserPicker,
} from '@forge/react';
import { invoke } from '@forge/bridge';

/* ------------------------------------------------------------------ */
/* Wording and colours                                                 */
/* ------------------------------------------------------------------ */

/** Shown wherever an assessment appears: people decide, not the agent. */
const FINAL_WORD = 'The team and its adviser decide. A qualified person must review this before anything is filed.';

/** HMRC's guidance that the agent compares the evidence with. */
const GUIDANCE = [
  {
    title: "CIRD81300: HMRC's summary of what counts as R&D",
    url: 'https://www.gov.uk/hmrc-internal-manuals/corporate-intangibles-research-and-development-manual/cird81300',
  },
  {
    title: 'CIRD81910: the Guidelines on the meaning of R&D for tax purposes',
    url: 'https://www.gov.uk/hmrc-internal-manuals/corporate-intangibles-research-and-development-manual/cird81910',
  },
  {
    title: 'CIRD81960: software projects',
    url: 'https://www.gov.uk/hmrc-internal-manuals/corporate-intangibles-research-and-development-manual/cird81960',
  },
];

/** HMRC's guidance on the Additional Information Form, where the rule for choosing projects comes from. */
const AIF_GUIDANCE_URL =
  'https://www.gov.uk/guidance/submit-detailed-information-before-you-claim-research-and-development-rd-tax-relief';

/** The page's tabs, in order. */
const TAB = { projects: 0, costs: 1, settings: 2, about: 3 };

/** Lozenge colours (UI Kit appearances) and words for each stored value. */
const ASSESSMENT_STYLE = {
  matches: { appearance: 'success', text: 'Matches the tests' },
  'does not match': { appearance: 'removed', text: 'Does not match' },
  unclear: { appearance: 'moved', text: 'Unclear' },
};
const TEST_STYLE = {
  met: { appearance: 'success', text: 'met' },
  'not met': { appearance: 'removed', text: 'not met' },
  unclear: { appearance: 'moved', text: 'unclear' },
};
const LABEL_STYLE = {
  direct: { appearance: 'success', text: 'direct' },
  indirect: { appearance: 'inprogress', text: 'indirect' },
  none: { appearance: 'default', text: 'none' },
};
const DECISION_STYLE = {
  approved: { appearance: 'success', text: 'Approved' },
  rejected: { appearance: 'removed', text: 'Rejected' },
};

/** HMRC's three tests, in the order the agent reports them. */
const TESTS = [
  { id: 'advance', name: 'Advance' },
  { id: 'uncertainty', name: 'Uncertainty' },
  { id: 'resolution', name: 'Resolution' },
];

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

/** "1 January 2025" for a YYYY-MM-DD date. UTC, so the day never shifts with the viewer's time zone. */
function longDate(day) {
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return day ?? '';
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** "11 Dec 2026" for a stored ISO time, in the viewer's own time zone. */
function shortDate(iso) {
  const date = new Date(iso);
  if (!iso || Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** "11 Dec 2026, 14:05" for a stored ISO time, in the viewer's own time zone. */
function dateAndTime(iso) {
  const date = new Date(iso);
  if (!iso || Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** "204 h", or "12.5 h". */
function hoursText(hours) {
  return `${Number(hours || 0).toLocaleString('en-GB', { maximumFractionDigits: 2 })} h`;
}

/** "140 to 170 h", or "170 h" when both figures are the same. */
function hoursRange(low, high) {
  return low === high ? hoursText(high) : `${Number(low || 0).toLocaleString('en-GB', { maximumFractionDigits: 2 })} to ${hoursText(high)}`;
}

/** Whole pence as whole pounds: 2133000 gives "£21,330". */
function pounds(pence) {
  return `£${Math.round((Number(pence) || 0) / 100).toLocaleString('en-GB')}`;
}

/** 0.831 gives "83%". */
function percent(ratio) {
  return `${Math.round((Number(ratio) || 0) * 100)}%`;
}

/** "1 project" or "8 projects". */
function count(number, word) {
  return `${number} ${word}${number === 1 ? '' : 's'}`;
}

/** The lines of a stored multi-line text, without blank ones. */
function linesOf(text) {
  return typeof text === 'string' ? text.split('\n').filter((line) => line.trim()) : [];
}

/** A plain sentence for a failed invoke(), which means the app itself failed or timed out. */
function messageOf(err) {
  const text = String(err?.message || err || '')
    .replace(/\s+/g, ' ')
    .replace(/[.\s]+$/, '')
    .slice(0, 200);
  return text ? `Something went wrong (${text}). Reload the page and try again.` : 'Something went wrong. Reload the page and try again.';
}

/* ------------------------------------------------------------------ */
/* Pieces of the Projects table                                        */
/* ------------------------------------------------------------------ */

/** The overall assessment as a coloured lozenge, or "Not assessed yet". */
const AssessmentLozenge = ({ value }) => {
  const style = ASSESSMENT_STYLE[value];
  if (!style) return <Text color="color.text.subtlest">Not assessed yet</Text>;
  return <Lozenge appearance={style.appearance}>{style.text}</Lozenge>;
};

/** One line per HMRC test with its result, as read from the agent's summary. */
const TestsCell = ({ tests }) => (
  <Stack space="space.050">
    {TESTS.map((test) => {
      const style = TEST_STYLE[tests?.[test.id]];
      return (
        <Inline key={test.id} space="space.050" alignBlock="center">
          <Text size="small">{test.name}</Text>
          {style ? <Lozenge appearance={style.appearance}>{style.text}</Lozenge> : <Text size="small">not stated</Text>}
        </Inline>
      );
    })}
  </Stack>
);

/** The first two warnings; the rest are in View details. */
const WarningsCell = ({ warnings = [] }) => {
  if (!warnings.length) return <Text size="small">None</Text>;
  const shown = warnings.slice(0, 2);
  return (
    <Stack space="space.050">
      {shown.map((warning, index) => (
        <Text key={index} size="small" maxLines={3}>
          {warning}
        </Text>
      ))}
      {warnings.length > shown.length && <Text size="small">{`${warnings.length - shown.length} more in View details`}</Text>}
    </Stack>
  );
};

/** Links to the epic's Confluence pages, which open in a new tab. */
const EvidenceCell = ({ pages = [] }) => {
  if (!pages.length) return <Text size="small">No linked page</Text>;
  return (
    <Stack space="space.050">
      {pages.map((page) => (
        <Link key={page.url} href={page.url} openNewTab>
          {page.title || 'Confluence page'}
        </Link>
      ))}
    </Stack>
  );
};

/**
 * The team's decision on the saved assessment, with Approve and Reject.
 * Approve is hidden once approved and Reject once rejected, so either can
 * replace the other.
 */
const DecisionCell = ({ row, busy, onApprove, onReject }) => {
  if (!row.assessment) return <Text size="small">Nothing to decide yet</Text>;
  const decision = row.decision;
  const style = decision ? DECISION_STYLE[decision.decision] : null;

  const buttons = [];
  if (decision?.decision !== 'approved') {
    buttons.push(
      <LoadingButton
        key="approve"
        appearance="primary"
        spacing="compact"
        isLoading={busy === 'approve'}
        isDisabled={Boolean(busy)}
        onClick={onApprove}
      >
        Approve
      </LoadingButton>
    );
  }
  if (decision?.decision !== 'rejected') {
    buttons.push(
      <Button key="reject" spacing="compact" isDisabled={Boolean(busy)} onClick={onReject}>
        Reject
      </Button>
    );
  }

  // alignInline="start" keeps the lozenge and buttons at their own width
  // instead of stretching across the column.
  return (
    <Stack space="space.100" alignInline="start">
      {style ? (
        <Stack space="space.050" alignInline="start">
          <Lozenge appearance={style.appearance} isBold>
            {style.text}
          </Lozenge>
          {decision.decidedBy && <User accountId={decision.decidedBy} />}
          <Text size="small">{shortDate(decision.decidedAt)}</Text>
          {decision.reason && <Text size="small">{`Reason: ${decision.reason}`}</Text>}
        </Stack>
      ) : (
        <Text size="small">No decision yet</Text>
      )}
      <ButtonGroup label={`Decide on the assessment of ${row.key}`}>{buttons}</ButtonGroup>
    </Stack>
  );
};

/** The table's columns. Widths are percentages of the table. */
const TABLE_HEAD = {
  cells: [
    { key: 'project', content: 'Project (epic)', width: 18 },
    { key: 'hours', content: 'Hours in period', width: 7 },
    { key: 'assessment', content: 'Assessment', width: 10 },
    { key: 'tests', content: 'Tests', width: 13 },
    { key: 'warnings', content: 'Warnings', width: 17 },
    { key: 'evidence', content: 'Evidence', width: 13 },
    { key: 'decision', content: 'Decision', width: 14 },
    { key: 'details', content: '', width: 8 },
  ],
};

/* ------------------------------------------------------------------ */
/* Rule-based checks                                                   */
/* ------------------------------------------------------------------ */

/** The columns of the rule-based checks table, in the order src/checks.js runs them. */
const CHECK_COLUMNS = [
  { id: 'page', title: 'Confluence page linked' },
  { id: 'uncertainty', title: 'Uncertainty named' },
  { id: 'failedApproach', title: 'Failed approach recorded' },
  { id: 'hours', title: 'Hours inside the period' },
  { id: 'rndLabels', title: 'rnd labels backed up' },
];
const CHECKS_HEAD = {
  cells: [
    { key: 'project', content: 'Project (epic)', width: 15 },
    ...CHECK_COLUMNS.map((column) => ({ key: column.id, content: column.title, width: 17 })),
  ],
};

/** One check: a tick or a warning sign, the word for it, then the reason and any phrase that matched. */
const CheckCell = ({ check }) => {
  if (!check) return <Text size="small">Not run</Text>;
  return (
    <Stack space="space.050" alignInline="start">
      <Inline space="space.050" alignBlock="center">
        <Icon
          glyph={check.passed ? 'status-success' : 'status-warning'}
          color={check.passed ? 'color.icon.success' : 'color.icon.warning'}
          label={check.passed ? 'Passed' : 'Warning'}
          size="small"
        />
        <Text size="small">{check.passed ? 'Passed' : 'Warning'}</Text>
      </Inline>
      <Text size="small">{check.reason}</Text>
    </Stack>
  );
};

/**
 * The rule-based checks for every epic, whether or not the agent has
 * assessed it. They come from src/checks.js through getProjectsOverview.
 */
const RuleBasedChecks = ({ rows, loading, failed }) => {
  const tableRows = rows.map((row) => {
    const checks = row.checks ?? [];
    const byId = Object.fromEntries(checks.map((check) => [check.id, check]));
    const warnings = checks.filter((check) => !check.passed).length;
    return {
      key: row.key,
      cells: [
        {
          key: 'project',
          content: (
            <Stack space="space.050">
              <Link href={`/browse/${row.key}`}>{row.key}</Link>
              <Text size="small">{row.summary}</Text>
              <Text size="small" color="color.text.subtlest">
                {warnings ? count(warnings, 'warning') : 'No warnings'}
              </Text>
            </Stack>
          ),
        },
        ...CHECK_COLUMNS.map((column) => ({ key: column.id, content: <CheckCell check={byId[column.id]} /> })),
      ],
    };
  });

  return (
    <Stack space="space.150">
      <Heading as="h2" size="medium">
        Rule-based checks
      </Heading>
      <Text>
        {'Simple text checks that work without Rovo. They look for set phrases in each epic, its work items, their ' +
          'comments and its linked Confluence pages, and compare worklog dates with the claim period. They do not ' +
          "understand the work: they are separate from the agent's assessment and decide nothing."}
      </Text>
      <DynamicTable
        head={CHECKS_HEAD}
        rows={tableRows}
        isLoading={loading}
        emptyView={<Text>{loading ? 'Running the checks…' : failed ? 'No checks to show.' : 'There are no epics to check.'}</Text>}
      />
    </Stack>
  );
};

/* ------------------------------------------------------------------ */
/* Modals                                                              */
/* ------------------------------------------------------------------ */

/** The work items table inside View details. */
const WORK_ITEMS_HEAD = {
  cells: [
    { key: 'key', content: 'Key', width: 9 },
    { key: 'summary', content: 'Summary', width: 27 },
    { key: 'status', content: 'Status', width: 10 },
    { key: 'label', content: 'Label', width: 9 },
    { key: 'reason', content: 'Reason', width: 35 },
    { key: 'confidence', content: 'Confidence', width: 10 },
  ],
};

/** View details: the assessment in full and every work item with its label, reason and confidence. */
const DetailsModal = ({ row, onClose }) => {
  const assessment = row.assessment;
  const workItemRows = row.workItems.map((item) => {
    const label = LABEL_STYLE[item.label];
    return {
      key: item.key,
      cells: [
        { key: 'key', content: <Link href={`/browse/${item.key}`}>{item.key}</Link> },
        { key: 'summary', content: <Text>{item.summary}</Text> },
        { key: 'status', content: <Text size="small">{item.status}</Text> },
        {
          key: 'label',
          content: label ? <Lozenge appearance={label.appearance}>{label.text}</Lozenge> : <Text size="small">No label yet</Text>,
        },
        { key: 'reason', content: <Text size="small">{item.reason ?? ''}</Text> },
        { key: 'confidence', content: <Text size="small">{item.confidence ?? ''}</Text> },
      ],
    };
  });

  return (
    <Modal onClose={onClose} width="x-large">
      <ModalHeader>
        <ModalTitle>{`${row.key} ${row.summary}`}</ModalTitle>
      </ModalHeader>
      <ModalBody>
        <Stack space="space.200">
          {assessment ? (
            <Stack space="space.150">
              <Inline space="space.100" alignBlock="center" shouldWrap>
                <AssessmentLozenge value={assessment.value} />
                <Text>Saved by</Text>
                {assessment.savedBy ? <User accountId={assessment.savedBy} /> : <Text>someone</Text>}
                <Text>{dateAndTime(assessment.savedAt)}</Text>
              </Inline>
              <Heading as="h3" size="small">
                HMRC's tests
              </Heading>
              <Stack space="space.075">
                {linesOf(assessment.testsSummary).map((line, index) => (
                  <Text key={index}>{line}</Text>
                ))}
              </Stack>
              <Heading as="h3" size="small">
                Warnings
              </Heading>
              {assessment.warnings.length ? (
                <List type="unordered">
                  {assessment.warnings.map((warning, index) => (
                    <ListItem key={index}>{warning}</ListItem>
                  ))}
                </List>
              ) : (
                <Text>None</Text>
              )}
            </Stack>
          ) : (
            <SectionMessage appearance="information" title="Not assessed yet">
              <Text>
                Ask R&D Claim Agent in Rovo chat to compare this project's evidence with HMRC's published R&D guidance. If
                you agree with its assessment, ask it to save it, and it will appear here. The agent needs Rovo on this
                site; without Rovo, the hours and checks still work.
              </Text>
            </SectionMessage>
          )}

          <DynamicTable
            caption={`Work items (${row.workItems.length})`}
            head={WORK_ITEMS_HEAD}
            rows={workItemRows}
            emptyView={<Text>This epic has no work items yet. Add the project's work items as children of the epic and log time on them.</Text>}
          />
          {assessment?.unlabelled?.length > 0 && (
            <Text>{`No label yet, because they were added after the assessment or left out: ${assessment.unlabelled.join(', ')}.`}</Text>
          )}
          {assessment && <Text size="small">{FINAL_WORD}</Text>}
        </Stack>
      </ModalBody>
      <ModalFooter>
        <Button appearance="primary" onClick={onClose}>
          Close
        </Button>
      </ModalFooter>
    </Modal>
  );
};

/**
 * Reject asks for a short reason, which is stored with the decision. The text
 * area is uncontrolled (no value prop): UI Kit keeps what's typed, and
 * onChange copies it into state for the Reject button.
 */
const RejectModal = ({ row, saving, error, onCancel, onConfirm }) => {
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const missing = !reason.trim();

  const submit = () => {
    setTried(true);
    if (!missing) onConfirm(reason.trim());
  };

  return (
    <Modal onClose={onCancel} width="medium">
      <ModalHeader>
        <ModalTitle>{`Reject the assessment of ${row.key}`}</ModalTitle>
      </ModalHeader>
      <ModalBody>
        <Stack space="space.100">
          <Text>Say briefly why. The reason is shown next to the decision for the team and its adviser.</Text>
          <Label labelFor="reject-reason">Reason</Label>
          <TextArea id="reject-reason" maxLength={500} isInvalid={tried && missing} onChange={(event) => setReason(event.target.value ?? '')} />
          {tried && missing && <ErrorMessage>Give a short reason.</ErrorMessage>}
          {error && <ErrorMessage>{error}</ErrorMessage>}
        </Stack>
      </ModalBody>
      <ModalFooter>
        <Button appearance="subtle" onClick={onCancel}>
          Cancel
        </Button>
        <LoadingButton appearance="danger" isLoading={saving} onClick={submit}>
          Reject
        </LoadingButton>
      </ModalFooter>
    </Modal>
  );
};

/* ------------------------------------------------------------------ */
/* Tabs                                                                */
/* ------------------------------------------------------------------ */

/** The Projects tab. */
const ProjectsTab = ({ overview, loading, loadError, notice, busy, onReload, onShowDetails, onApprove, onReject }) => {
  const rows = overview?.rows ?? [];
  const assessed = rows.filter((row) => row.assessment).length;
  const approved = rows.filter((row) => row.decision?.decision === 'approved').length;
  const rejected = rows.filter((row) => row.decision?.decision === 'rejected').length;

  const tableRows = rows.map((row) => ({
    key: row.key,
    cells: [
      {
        key: 'project',
        content: (
          <Stack space="space.050">
            <Link href={`/browse/${row.key}`}>{row.key}</Link>
            <Text>{row.summary}</Text>
          </Stack>
        ),
      },
      { key: 'hours', content: <Text>{hoursText(row.hoursInPeriod)}</Text> },
      { key: 'assessment', content: <AssessmentLozenge value={row.assessment?.value} /> },
      { key: 'tests', content: row.assessment ? <TestsCell tests={row.assessment.tests} /> : '' },
      { key: 'warnings', content: row.assessment ? <WarningsCell warnings={row.assessment.warnings} /> : '' },
      { key: 'evidence', content: <EvidenceCell pages={row.confluencePages} /> },
      {
        key: 'decision',
        content: <DecisionCell row={row} busy={busy[row.key]} onApprove={() => onApprove(row)} onReject={() => onReject(row)} />,
      },
      {
        key: 'details',
        content: (
          <Button spacing="compact" appearance="subtle" onClick={() => onShowDetails(row.key)}>
            View details
          </Button>
        ),
      },
    ],
  }));

  return (
    <Stack space="space.200">
      {overview && (
        <Inline space="space.200" alignBlock="center" spread="space-between" shouldWrap>
          <Text>
            {`${count(rows.length, 'project')} with ${hoursText(overview.totalHours)} logged in the claim period, ` +
              `${longDate(overview.period.start)} to ${longDate(overview.period.end)}` +
              `${overview.periodSource === 'default' ? ' (the 12 months up to today, until you save a claim period on the Settings tab)' : ''}. ` +
              `${assessed} assessed, ${approved} approved, ${rejected} rejected.`}
          </Text>
          <Button appearance="subtle" onClick={onReload} isDisabled={loading}>
            Refresh
          </Button>
        </Inline>
      )}

      {notice && (
        <SectionMessage appearance={notice.appearance} title={notice.title}>
          <Text>{notice.text}</Text>
        </SectionMessage>
      )}

      {loadError && (
        <SectionMessage appearance="error" title="The projects could not be loaded">
          <Text>{loadError}</Text>
          <Button onClick={onReload}>Try again</Button>
        </SectionMessage>
      )}

      <DynamicTable
        caption="Projects in this Jira space"
        head={TABLE_HEAD}
        rows={tableRows}
        isLoading={loading}
        emptyView={
          <Text>
            {loading
              ? 'Loading the projects…'
              : loadError
                ? 'No projects to show.'
                : "There are no epics in this Jira space that you can see. Each R&D project is one epic: create an epic for the project, add the project's work items as its children, log time on them, then press Refresh."}
          </Text>
        }
      />

      <Text size="small">
        {"Each epic is one project. An assessment is R&D Claim Agent's comparison of the project's evidence with HMRC's " +
          `published R&D guidance. ${FINAL_WORD}`}
      </Text>

      <RuleBasedChecks rows={rows} loading={loading} failed={Boolean(loadError)} />
    </Stack>
  );
};

/** The Costs tab's tables. Widths are percentages of the table. */
const COSTS_HEAD = {
  cells: [
    { key: 'project', content: 'Project (epic)', width: 30 },
    { key: 'hours', content: 'Hours', width: 14 },
    { key: 'low', content: 'Low cost', width: 12 },
    { key: 'high', content: 'High cost', width: 12 },
    { key: 'share', content: 'Share', width: 8 },
    { key: 'form', content: 'On the form', width: 24 },
  ],
};
const NOT_COUNTED_HEAD = {
  cells: [
    { key: 'project', content: 'Project (epic)', width: 35 },
    { key: 'why', content: 'Why it does not count', width: 65 },
  ],
};

/** "£45" or "£52.50" for a rate in pounds. */
function rateText(rate) {
  const value = Number(rate) || 0;
  return `£${value.toLocaleString('en-GB', { minimumFractionDigits: value % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
}

/**
 * The Costs tab: hours and a cost range for each project that counts, the
 * projects HMRC's Additional Information Form must describe, and why. All the
 * numbers come from src/costs.js through the getCosts resolver.
 */
const CostsTab = ({ state, draft, onReload, onOpenSettings, onCreateDraft }) => {
  const { costs, loading, error, needsSettings } = state;

  if (needsSettings) {
    return (
      <SectionMessage appearance="information" title="Save your settings first">
        <Text>{error}</Text>
        <Button onClick={onOpenSettings}>Open Settings</Button>
      </SectionMessage>
    );
  }
  if (error) {
    return (
      <SectionMessage appearance="error" title="The costs could not be worked out">
        <Text>{error}</Text>
        <Button onClick={onReload}>Try again</Button>
      </SectionMessage>
    );
  }
  if (!costs) return <Text>{loading ? 'Working out the costs…' : ''}</Text>;

  const { result, period } = costs;
  const projectRows = result.projects.map((project) => ({
    key: project.key,
    cells: [
      {
        key: 'project',
        content: (
          <Stack space="space.050">
            <Link href={`/browse/${project.key}`}>{project.key}</Link>
            <Text>{project.summary}</Text>
          </Stack>
        ),
      },
      { key: 'hours', content: <Text>{hoursRange(project.hoursLow, project.hoursHigh)}</Text> },
      { key: 'low', content: <Text>{pounds(project.costLowPence)}</Text> },
      { key: 'high', content: <Text>{pounds(project.costHighPence)}</Text> },
      { key: 'share', content: <Text>{percent(project.share)}</Text> },
      {
        key: 'form',
        content: project.chosen ? (
          <Lozenge appearance="success" isBold>
            Describe on the form
          </Lozenge>
        ) : (
          <Text size="small">Not needed</Text>
        ),
      },
    ],
  }));
  if (projectRows.length) {
    projectRows.push({
      key: 'total',
      cells: [
        { key: 'project', content: <Text>Total</Text> },
        { key: 'hours', content: <Text>{hoursRange(result.totals.hoursLow, result.totals.hoursHigh)}</Text> },
        { key: 'low', content: <Text>{pounds(result.totals.costLowPence)}</Text> },
        { key: 'high', content: <Text>{pounds(result.totals.costHighPence)}</Text> },
        { key: 'share', content: <Text>100%</Text> },
        { key: 'form', content: <Text size="small">{`${count(result.chosen.keys.length, 'project')} to describe`}</Text> },
      ],
    });
  }
  const notCountedRows = result.notCounted.map((item) => ({
    key: item.key,
    cells: [
      {
        key: 'project',
        content: (
          <Stack space="space.050">
            <Link href={`/browse/${item.key}`}>{item.key}</Link>
            <Text size="small">{item.summary}</Text>
          </Stack>
        ),
      },
      { key: 'why', content: <Text size="small">{item.text}</Text> },
    ],
  }));

  const counting = result.projects.length;
  const shares =
    `Together they cover ${percent(result.chosen.shareHigh)} of the high figure` +
    (result.chosen.shareLow === null ? '.' : ` and ${percent(result.chosen.shareLow)} of the low figure.`);

  return (
    <Stack space="space.200">
      <Inline space="space.200" alignBlock="center" spread="space-between" shouldWrap>
        <Text>
          {counting
            ? `${count(counting, 'project')} ${counting === 1 ? 'counts' : 'count'}: the saved assessment says the evidence matches ` +
              `the tests and the team approved it. Staff costs in the claim period, ${longDate(period.start)} to ` +
              `${longDate(period.end)}: ${pounds(result.totals.costLowPence)} to ${pounds(result.totals.costHighPence)}.`
            : 'No project counts yet. A project counts once R&D Claim Agent has saved an assessment that says the evidence ' +
              'matches the tests, and the team has approved it on the Projects tab. The agent works in Rovo chat, so on a ' +
              'site without Rovo this tab stays empty.'}
        </Text>
        <Button appearance="subtle" onClick={onReload} isDisabled={loading}>
          Refresh
        </Button>
      </Inline>

      <DynamicTable
        caption="Projects that count"
        head={COSTS_HEAD}
        rows={projectRows}
        isLoading={loading}
        emptyView={<Text>No project counts yet.</Text>}
      />
      <Text>{costs.note}</Text>

      <Heading as="h2" size="medium">
        Projects the form must describe
      </Heading>
      <Text>{result.rule.text}</Text>
      {result.chosen.keys.length > 0 && <Text>{`${result.chosen.keys.join(', ')}. ${shares}`}</Text>}
      <Link href={AIF_GUIDANCE_URL} openNewTab>
        HMRC: submit detailed information before you claim R&D tax relief
      </Link>

      {result.warnings.length > 0 && (
        <SectionMessage appearance="warning" title="Check these before relying on the figures">
          <List type="unordered">
            {result.warnings.map((warning, index) => (
              <ListItem key={index}>{warning}</ListItem>
            ))}
          </List>
        </SectionMessage>
      )}

      {notCountedRows.length > 0 && (
        <DynamicTable caption={`Not counted (${notCountedRows.length})`} head={NOT_COUNTED_HEAD} rows={notCountedRows} />
      )}

      <FormDraftSection draft={draft} canCreate={result.chosen.keys.length > 0 && !loading} onCreate={onCreateDraft} />

      <Text size="small">
        {'How the figures work: hours count when they were logged inside the claim period on a work item the saved ' +
          'assessment labels direct or indirect. The high figure counts all of them; the low figure only labels with high ' +
          `confidence. Cost is hours times each person's rate from the Settings tab, or the default rate of ` +
          `${rateText(costs.defaultRate)} an hour${costs.ownRates ? ` (${count(costs.ownRates, 'person')} with their own rate)` : ''}.`}
      </Text>
      <Text size="small">{FINAL_WORD}</Text>
    </Stack>
  );
};

/**
 * The Costs tab's form draft section: the Create form draft button and what
 * it made. The page it writes quotes the team's records word for word under
 * HMRC's six headings, with a link to each source (src/form.js).
 */
const FormDraftSection = ({ draft, canCreate, onCreate }) => {
  const made = draft.result;
  const quotes = made ? made.projects.reduce((sum, project) => sum + project.quotes, 0) : 0;
  return (
    <Stack space="space.100">
      <Heading as="h2" size="medium">
        Form draft in Confluence
      </Heading>
      <Text>
        {'For each project marked "Describe on the form", this makes a Confluence page with the six headings of HMRC\'s ' +
          'Additional Information Form. Under each heading it quotes, word for word, the parts of the team\'s Jira and ' +
          'Confluence records that may help, each linked to where it came from, and the sixth heading gets the figures above. ' +
          'Fixed rules put it together, not AI. The team and its adviser write the answers.'}
      </Text>
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <LoadingButton appearance="primary" isLoading={draft.loading} isDisabled={!canCreate} onClick={onCreate}>
          Create form draft
        </LoadingButton>
        <Text size="small">Pressing it again adds a new version of the same page.</Text>
      </Inline>
      {draft.error && (
        <SectionMessage appearance="error" title="The draft was not made">
          <Text>{draft.error}</Text>
        </SectionMessage>
      )}
      {made && (
        <SectionMessage appearance="success" title={made.page.action === 'created' ? 'Draft page created' : 'Draft page updated'}>
          <Text>
            {`${made.page.title}, version ${made.page.version}, in Confluence space ${made.confluenceSpace}: ` +
              `${count(quotes, 'quote')} from the records of ${made.projects.map((project) => project.epicKey).join(', ')}.`}
          </Text>
          {made.page.url ? (
            <Link href={made.page.url} openNewTab>
              Open the draft in Confluence
            </Link>
          ) : null}
          {made.emptyHeadings.length > 0 && (
            <Text>{`Nothing was picked out for ${count(made.emptyHeadings.length, 'heading')}, which the team writes from scratch: ${made.emptyHeadings.join('; ')}.`}</Text>
          )}
          {made.unreadPages.length > 0 && <Text>{`Not read: ${made.unreadPages.join('; ')}.`}</Text>}
        </SectionMessage>
      )}
    </Stack>
  );
};

/** The Settings tab's rates per person table. */
const RATES_HEAD = {
  cells: [
    { key: 'person', content: 'Person', width: 50 },
    { key: 'rate', content: 'Hourly rate', width: 30 },
    { key: 'remove', content: '', width: 20 },
  ],
};

/**
 * The Settings tab's form. It is only shown once the saved settings have
 * loaded, because the date pickers and text boxes take their starting values
 * once (defaultValue) and then keep what the person types.
 */
const SettingsForm = ({ settings, onSaved }) => {
  const [periodStart, setPeriodStart] = useState(settings.period.start);
  const [periodEnd, setPeriodEnd] = useState(settings.period.end);
  const [defaultRate, setDefaultRate] = useState(settings.defaultRate === null ? '' : String(settings.defaultRate));
  const [rates, setRates] = useState(settings.rates ?? []);
  const [spaceKey, setSpaceKey] = useState(settings.confluenceSpaceKey ?? '');
  const [person, setPerson] = useState(null); // the person chosen in the picker
  const [personRate, setPersonRate] = useState('');
  const [addRound, setAddRound] = useState(0); // a new value empties the picker and rate box
  const [addError, setAddError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState([]);
  const [savedNow, setSavedNow] = useState(false);

  const changed = (setter) => (value) => {
    setter(value);
    setSavedNow(false);
  };

  const addRate = () => {
    setAddError(null);
    const rate = Number(String(personRate).trim().replace(/^£\s*/, '').replace(/,/g, ''));
    if (!person?.id) return setAddError('Choose a person first.');
    if (!String(personRate).trim() || !Number.isFinite(rate) || rate <= 0) return setAddError(`Enter ${person.name || 'their'}'s hourly rate in pounds.`);
    if (rates.some((entry) => entry.accountId === person.id)) {
      return setAddError(`${person.name || 'That person'} already has a rate. Remove it first to change it.`);
    }
    setRates((current) => [...current, { accountId: person.id, rate }]);
    setPerson(null);
    setPersonRate('');
    setAddRound((round) => round + 1);
    setSavedNow(false);
    return undefined;
  };

  const removeRate = (accountId) => {
    setRates((current) => current.filter((entry) => entry.accountId !== accountId));
    setSavedNow(false);
  };

  const save = async () => {
    setSaving(true);
    setErrors([]);
    setSavedNow(false);
    try {
      const result = await invoke('saveSettings', { periodStart, periodEnd, defaultRate, rates, confluenceSpaceKey: spaceKey });
      if (result?.ok) {
        setSavedNow(true);
        onSaved(result.settings);
      } else {
        setErrors(result?.errors?.length ? result.errors : ['The settings were not saved.']);
      }
    } catch (err) {
      setErrors([messageOf(err)]);
    } finally {
      setSaving(false);
    }
  };

  const rateRows = rates.map((entry) => ({
    key: entry.accountId,
    cells: [
      { key: 'person', content: <User accountId={entry.accountId} /> },
      { key: 'rate', content: <Text>{`${rateText(entry.rate)} an hour`}</Text> },
      {
        key: 'remove',
        content: (
          <Button appearance="subtle" spacing="compact" onClick={() => removeRate(entry.accountId)}>
            Remove
          </Button>
        ),
      },
    ],
  }));

  return (
    <Stack space="space.300">
      <Text>
        These settings are shared by everyone who uses the R&D claim page and R&D Claim Agent in this Jira space. The
        Projects and Costs tabs and the agent use them whenever no other dates are given.
      </Text>

      <Stack space="space.100">
        <Heading as="h2" size="medium">
          Claim period
        </Heading>
        <Text>Usually the company's accounting period, up to 12 months. Hours count when their worklog starts on a day inside it.</Text>
        <Inline space="space.300" shouldWrap>
          <Stack space="space.050">
            <Label labelFor="period-start">First day</Label>
            <DatePicker id="period-start" name="period-start" locale="en-GB" defaultValue={periodStart} onChange={changed(setPeriodStart)} />
          </Stack>
          <Stack space="space.050">
            <Label labelFor="period-end">Last day</Label>
            <DatePicker id="period-end" name="period-end" locale="en-GB" defaultValue={periodEnd} onChange={changed(setPeriodEnd)} />
          </Stack>
        </Inline>
      </Stack>

      <Stack space="space.100">
        <Heading as="h2" size="medium">
          Hourly rates
        </Heading>
        <Label labelFor="default-rate">Default hourly rate (£)</Label>
        <Textfield
          id="default-rate"
          name="default-rate"
          width="small"
          defaultValue={defaultRate}
          onChange={(event) => changed(setDefaultRate)(event?.target?.value ?? '')}
        />
        <HelperMessage>Type the staff cost of an hour of work in pounds, such as 45. It applies to everyone without their own rate below.</HelperMessage>

        <Text>Rates per person are optional. A person's rate replaces the default for the hours they logged.</Text>
        {rateRows.length > 0 && <DynamicTable head={RATES_HEAD} rows={rateRows} />}
        <Inline space="space.200" alignBlock="end" shouldWrap>
          <UserPicker key={`person-${addRound}`} name="rate-person" label="Person" placeholder="Choose a person" onChange={(user) => setPerson(user ?? null)} />
          <Stack space="space.050">
            <Label labelFor="person-rate">Their hourly rate (£)</Label>
            <Textfield
              key={`rate-${addRound}`}
              id="person-rate"
              name="person-rate"
              width="small"
              onChange={(event) => setPersonRate(event?.target?.value ?? '')}
            />
          </Stack>
          <Button onClick={addRate}>Add rate</Button>
        </Inline>
        {addError && <ErrorMessage>{addError}</ErrorMessage>}
      </Stack>

      <Stack space="space.100">
        <Heading as="h2" size="medium">
          Confluence space for the form draft
        </Heading>
        <Label labelFor="space-key">Confluence space key</Label>
        <Textfield id="space-key" name="space-key" width="small" defaultValue={spaceKey} onChange={(event) => changed(setSpaceKey)(event?.target?.value ?? '')} />
        <HelperMessage>The Create form draft button on the Costs tab writes the draft page in this space. It starts as this Jira space's key.</HelperMessage>
      </Stack>

      {errors.length > 0 && (
        <Stack space="space.050">
          {errors.map((error, index) => (
            <ErrorMessage key={index}>{error}</ErrorMessage>
          ))}
        </Stack>
      )}
      {savedNow && (
        <SectionMessage appearance="success" title="Settings saved">
          <Text>The Projects and Costs tabs and R&D Claim Agent now use these settings.</Text>
        </SectionMessage>
      )}
      <Inline space="space.200" alignBlock="center" shouldWrap>
        <LoadingButton appearance="primary" isLoading={saving} onClick={save}>
          Save settings
        </LoadingButton>
        {settings.savedAt ? (
          <Inline space="space.050" alignBlock="center">
            <Text size="small">Last saved by</Text>
            {settings.savedBy ? <User accountId={settings.savedBy} /> : <Text size="small">someone</Text>}
            <Text size="small">{dateAndTime(settings.savedAt)}</Text>
          </Inline>
        ) : (
          <Text size="small">Not saved yet: until you save a claim period, the page uses the 12 months up to today.</Text>
        )}
      </Inline>
    </Stack>
  );
};

/**
 * The Settings tab's Show saved assessments section. The button fetches every
 * saved assessment in this Jira space, with its work item labels, and shows
 * it as JSON in a read-only box to copy from. Saved to a file, the JSON is
 * scored against an answer key on your own computer (scripts/eval.mjs), so
 * the answer key never goes near the site.
 */
const SavedAssessmentsExport = () => {
  const [state, setState] = useState({ loading: false, error: null, data: null });

  const show = async () => {
    setState((current) => ({ ...current, loading: true, error: null }));
    try {
      const result = await invoke('exportAssessments');
      if (result?.ok) setState({ loading: false, error: null, data: result.data });
      else setState({ loading: false, error: result?.error ?? 'The saved assessments could not be loaded.', data: null });
    } catch (err) {
      setState({ loading: false, error: messageOf(err), data: null });
    }
  };

  const { data } = state;
  return (
    <Stack space="space.100">
      <Heading as="h2" size="medium">
        Saved assessments
      </Heading>
      <Text>
        Every assessment the agent saved in this Jira space, with its work item labels, as JSON. Copy it into a file to
        check the agent against your own answers.
      </Text>
      <Inline space="space.200" alignBlock="center" shouldWrap>
        <LoadingButton isLoading={state.loading} onClick={show}>
          {data ? 'Show them again' : 'Show saved assessments'}
        </LoadingButton>
      </Inline>
      {state.error && <ErrorMessage>{state.error}</ErrorMessage>}
      {data && (
        <Stack space="space.050">
          <Label labelFor="saved-assessments">{`${count(data.savedCount, 'saved assessment')}, ${count(data.labelCount, 'work item label')}`}</Label>
          {data.savedCount === 0 && (
            <Text>Nothing is saved yet. R&D Claim Agent saves an assessment when you ask it to in Rovo chat.</Text>
          )}
          {/* A new key for each export starts the box again with the new text. */}
          <TextArea
            key={data.exportedAt}
            id="saved-assessments"
            name="saved-assessments"
            isReadOnly
            isMonospaced
            resize="vertical"
            minimumRows={12}
            defaultValue={JSON.stringify(data, null, 2)}
          />
          <HelperMessage>Click in the box, select all and copy.</HelperMessage>
        </Stack>
      )}
    </Stack>
  );
};

/** The Settings tab: the form once the saved settings have loaded, then the Show saved assessments section. */
const SettingsTab = ({ state, onSaved, onReload }) => {
  if (state.error) {
    return (
      <SectionMessage appearance="error" title="The settings could not be loaded">
        <Text>{state.error}</Text>
        <Button onClick={onReload}>Try again</Button>
      </SectionMessage>
    );
  }
  if (!state.settings) return <Text>{state.loading ? 'Loading the settings…' : ''}</Text>;
  return (
    <Stack space="space.500">
      {/* A new key after each load starts the form again from what is saved. */}
      <SettingsForm key={`settings-${state.version}`} settings={state.settings} onSaved={onSaved} />
      <SavedAssessmentsExport />
    </Stack>
  );
};

/** The About tab: what the page is for and how to use it. */
const AboutTab = () => (
  <Stack space="space.200">
    <Heading as="h2" size="medium">
      What this page shows
    </Heading>
    <Text>
      Each epic in this Jira space is one project. For each one, the Projects tab shows the hours logged in the claim
      period, the linked Confluence pages and, once saved, R&D Claim Agent's assessment: its comparison of the project's
      evidence with HMRC's published R&D guidance, test by test, with a label for each work item. Under the table,
      rule-based checks look for set phrases and hours outside the claim period. They work without Rovo.
    </Text>
    <Text>
      The Costs tab totals the hours and staff costs of the projects whose assessment the team approved, and names the
      projects HMRC's Additional Information Form must describe. Fixed rules work these out, not AI. The Settings tab holds
      the claim period, the hourly rates and the Confluence space for the form draft.
    </Text>

    <Heading as="h2" size="medium">
      How to assess a project
    </Heading>
    <List type="ordered">
      <ListItem>Save your claim period and hourly rates on the Settings tab.</ListItem>
      <ListItem>Open Ask Rovo in Jira and start a chat with R&D Claim Agent.</ListItem>
      <ListItem>Ask it to compare a project's evidence with HMRC's published R&D guidance.</ListItem>
      <ListItem>Check its answer. If you agree with it, ask it to save the assessment.</ListItem>
      <ListItem>Come back here and approve or reject the assessment. A rejection needs a short reason.</ListItem>
    </List>
    <Text>Saving a new assessment of an epic replaces the old one and clears the decision on it.</Text>

    <Heading as="h2" size="medium">
      How to make the form draft
    </Heading>
    <Text>
      Once the team has approved its assessments, open the Costs tab and press Create form draft. For each project marked
      "Describe on the form", it makes a page in the Confluence space on the Settings tab with the six headings of HMRC's
      Additional Information Form. Under each heading it quotes the team's own words from Jira and Confluence that may help,
      each linked to its source, and lists any heading it found nothing for. It never writes the answers: the team and its
      adviser do.
    </Text>

    <Heading as="h2" size="medium">
      The guidance
    </Heading>
    <Stack space="space.075">
      {GUIDANCE.map((item) => (
        <Link key={item.url} href={item.url} openNewTab>
          {item.title}
        </Link>
      ))}
    </Stack>

    <SectionMessage appearance="information" title="People decide">
      <Text>{`R&D Claim Agent organises the team's own evidence and compares it with HMRC's guidance. It never decides what qualifies, and it never works out costs or writes the form draft: people do that on this page. ${FINAL_WORD}`}</Text>
    </SectionMessage>

    <Text size="small">
      The page reads Jira as you, so it only shows epics you can see. Saved assessments and decisions are kept in this
      app's own storage.
    </Text>
  </Stack>
);

/* ------------------------------------------------------------------ */
/* The page                                                            */
/* ------------------------------------------------------------------ */

const App = () => {
  const [overview, setOverview] = useState(null); // what getProjectsOverview returned
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [notice, setNotice] = useState(null); // { appearance, title, text } shown above the table
  const [busy, setBusy] = useState({}); // { [epicKey]: 'approve' | 'reject' } while a decision is saving
  const [detailsKey, setDetailsKey] = useState(null); // the epic whose details are open
  const [rejectKey, setRejectKey] = useState(null); // the epic being rejected
  const [rejectError, setRejectError] = useState(null);
  const [tab, setTab] = useState(TAB.projects); // the open tab
  // The Costs tab loads when it is first opened, and again after anything that changes the figures.
  const [costsState, setCostsState] = useState({ costs: null, loading: false, error: null, needsSettings: false, stale: true });
  // version goes up on every load of the settings, so the form starts again from what is saved.
  const [settingsState, setSettingsState] = useState({ settings: null, loading: true, error: null, version: 0 });
  // The Create form draft button on the Costs tab: what it made last, or why it failed.
  const [draftState, setDraftState] = useState({ loading: false, error: null, result: null });

  // Loads (or reloads) every row from the resolver.
  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const result = await invoke('getProjectsOverview');
      if (result?.ok) {
        setOverview(result);
      } else {
        setOverview(null);
        setLoadError(result?.error ?? 'The projects could not be loaded.');
      }
    } catch (err) {
      setOverview(null);
      setLoadError(messageOf(err));
    } finally {
      setLoading(false);
    }
  }, []);

  // Loads (or reloads) the Costs tab's figures.
  const loadCosts = useCallback(async () => {
    setCostsState((current) => ({ ...current, loading: true, error: null, needsSettings: false, stale: false }));
    try {
      const result = await invoke('getCosts');
      if (result?.ok) {
        setCostsState({ costs: result, loading: false, error: null, needsSettings: false, stale: false });
      } else {
        setCostsState({
          costs: null,
          loading: false,
          error: result?.error ?? 'The costs could not be worked out.',
          needsSettings: Boolean(result?.needsSettings),
          stale: false,
        });
      }
    } catch (err) {
      setCostsState({ costs: null, loading: false, error: messageOf(err), needsSettings: false, stale: false });
    }
  }, []);

  // Loads (or reloads) the saved settings.
  const loadSettings = useCallback(async () => {
    setSettingsState((current) => ({ ...current, loading: true, error: null }));
    try {
      const result = await invoke('getSettings');
      if (result?.ok) {
        setSettingsState((current) => ({ settings: result.settings, loading: false, error: null, version: current.version + 1 }));
      } else {
        setSettingsState((current) => ({ ...current, loading: false, error: result?.error ?? 'The settings could not be loaded.' }));
      }
    } catch (err) {
      setSettingsState((current) => ({ ...current, loading: false, error: messageOf(err) }));
    }
  }, []);

  useEffect(() => {
    load();
    loadSettings();
  }, [load, loadSettings]);

  // Opening the Costs tab loads its figures when they are missing or out of date.
  useEffect(() => {
    if (tab === TAB.costs && costsState.stale && !costsState.loading) loadCosts();
  }, [tab, costsState.stale, costsState.loading, loadCosts]);

  /** The Create form draft button: writes the Confluence page and shows what it made. */
  const createDraft = async () => {
    setDraftState((current) => ({ ...current, loading: true, error: null }));
    try {
      const result = await invoke('createFormDraft');
      if (result?.ok) setDraftState({ loading: false, error: null, result });
      else setDraftState({ loading: false, error: result?.error ?? 'The draft was not made.', result: null });
    } catch (err) {
      setDraftState({ loading: false, error: messageOf(err), result: null });
    }
  };

  /** Anything that changes the figures marks the Costs tab out of date. */
  const costsChanged = () => setCostsState((current) => ({ ...current, stale: true }));

  /** After saving settings: keep them, and reload the projects and costs, which depend on them. */
  const settingsSaved = (settings) => {
    setSettingsState((current) => ({ ...current, settings }));
    costsChanged();
    load();
  };

  /**
   * Saves a decision through the resolver. It sends the time the assessment
   * was saved, so a decision is never stored against a newer assessment the
   * person hasn't seen. On success only this row changes.
   */
  const decide = async (row, decision, reason = '') => {
    setBusy((current) => ({ ...current, [row.key]: decision }));
    setNotice(null);
    try {
      const result = await invoke('decideAssessment', {
        epicKey: row.key,
        decision,
        reason,
        assessmentSavedAt: row.assessment?.savedAt,
      });
      if (result?.ok) {
        setOverview((current) => ({
          ...current,
          rows: current.rows.map((item) => (item.key === row.key ? { ...item, decision: result.decision } : item)),
        }));
        costsChanged();
        return { ok: true };
      }
      if (result?.stale) {
        setNotice({ appearance: 'warning', title: `The assessment of ${row.key} has changed`, text: result.error });
        load();
        return { ok: false, done: true };
      }
      return { ok: false, error: result?.error ?? 'The decision was not saved.' };
    } catch (err) {
      return { ok: false, error: messageOf(err) };
    } finally {
      setBusy((current) => {
        const next = { ...current };
        delete next[row.key];
        return next;
      });
    }
  };

  const approve = async (row) => {
    const result = await decide(row, 'approve');
    if (!result.ok && result.error) {
      setNotice({ appearance: 'error', title: `${row.key} was not approved`, text: result.error });
    }
  };

  const openReject = (row) => {
    setRejectError(null);
    setRejectKey(row.key);
  };

  const confirmReject = async (row, reason) => {
    setRejectError(null);
    const result = await decide(row, 'reject', reason);
    if (result.ok || result.done) setRejectKey(null);
    else setRejectError(result.error);
  };

  const rows = overview?.rows ?? [];
  const detailsRow = rows.find((row) => row.key === detailsKey);
  const rejectRow = rows.find((row) => row.key === rejectKey);

  return (
    <Stack space="space.200">
      <Tabs id="rd-claim-tabs" selected={tab} onChange={(index) => setTab(index)}>
        <TabList>
          <Tab>Projects</Tab>
          <Tab>Costs</Tab>
          <Tab>Settings</Tab>
          <Tab>About</Tab>
        </TabList>
        <TabPanel>
          <Box paddingBlockStart="space.200">
            <ProjectsTab
              overview={overview}
              loading={loading}
              loadError={loadError}
              notice={notice}
              busy={busy}
              onReload={load}
              onShowDetails={setDetailsKey}
              onApprove={approve}
              onReject={openReject}
            />
          </Box>
        </TabPanel>
        <TabPanel>
          <Box paddingBlockStart="space.200">
            <CostsTab
              state={costsState}
              draft={draftState}
              onReload={loadCosts}
              onOpenSettings={() => setTab(TAB.settings)}
              onCreateDraft={createDraft}
            />
          </Box>
        </TabPanel>
        <TabPanel>
          <Box paddingBlockStart="space.200">
            <SettingsTab state={settingsState} onSaved={settingsSaved} onReload={loadSettings} />
          </Box>
        </TabPanel>
        <TabPanel>
          <Box paddingBlockStart="space.200">
            <AboutTab />
          </Box>
        </TabPanel>
      </Tabs>

      <ModalTransition>
        {detailsRow && <DetailsModal row={detailsRow} onClose={() => setDetailsKey(null)} />}
      </ModalTransition>
      <ModalTransition>
        {rejectRow && (
          <RejectModal
            row={rejectRow}
            saving={busy[rejectRow.key] === 'reject'}
            error={rejectError}
            onCancel={() => setRejectKey(null)}
            onConfirm={(reason) => confirmReject(rejectRow, reason)}
          />
        )}
      </ModalTransition>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
