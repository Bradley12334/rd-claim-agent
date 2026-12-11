/**
 * Front end for the "R&D claim" project page, built with UI Kit.
 *
 * UI Kit only renders components from @forge/react (no <div> or <p>), and
 * all data comes from the backend resolver in src/index.js through invoke():
 *
 *   getProjectsOverview  one row per epic in this Jira space: hours in the
 *                        claim period, linked Confluence pages, work items,
 *                        the agent's saved assessment and the team's decision
 *   decideAssessment     saves Approve or Reject for one epic's assessment
 *
 * The page has two tabs: Projects (the table) and About. The resolver reads
 * Jira as the person looking at the page, so they only see epics they can see
 * in Jira. Who approved or rejected is worked out by the resolver from Forge's
 * context, never sent from here.
 */
import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  DynamicTable,
  ErrorMessage,
  Heading,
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
  User,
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

/** "1 project" or "8 projects". */
function count(number, word) {
  return `${number} ${word}${number === 1 ? '' : 's'}`;
}

/** The lines of a stored multi-line text, without blank ones. */
function linesOf(text) {
  return typeof text === 'string' ? text.split('\n').filter((line) => line.trim()) : [];
}

/** The message of a failed invoke(), as plain text. */
function messageOf(err) {
  return String(err?.message || err || 'Something went wrong.');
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
                {assessment.savedBy ? <User accountId={assessment.savedBy} /> : <Text>{assessment.savedByName || 'someone'}</Text>}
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
                Ask R&D Claim Agent in Rovo to compare this project's evidence with HMRC's published R&D guidance. If you
                agree with its assessment, ask it to save it, and it will appear here.
              </Text>
            </SectionMessage>
          )}

          <DynamicTable
            caption={`Work items (${row.workItems.length})`}
            head={WORK_ITEMS_HEAD}
            rows={workItemRows}
            emptyView={<Text>This epic has no work items.</Text>}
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
              `${longDate(overview.period.start)} to ${longDate(overview.period.end)}. ` +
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
        emptyView={<Text>{loading ? 'Loading the projects…' : 'There are no epics in this Jira space that you can see.'}</Text>}
      />

      <Text size="small">
        {"Each epic is one project. An assessment is R&D Claim Agent's comparison of the project's evidence with HMRC's " +
          `published R&D guidance. ${FINAL_WORD}`}
      </Text>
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
      evidence with HMRC's published R&D guidance, test by test, with a label for each work item.
    </Text>

    <Heading as="h2" size="medium">
      How to assess a project
    </Heading>
    <List type="ordered">
      <ListItem>Open Ask Rovo in Jira and start a chat with R&D Claim Agent.</ListItem>
      <ListItem>Ask it to compare a project's evidence with HMRC's published R&D guidance.</ListItem>
      <ListItem>Check its answer. If you agree with it, ask it to save the assessment.</ListItem>
      <ListItem>Come back here and approve or reject the assessment. A rejection needs a short reason.</ListItem>
    </List>
    <Text>Saving a new assessment of an epic replaces the old one and clears the decision on it.</Text>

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
      <Text>{`R&D Claim Agent organises the team's own evidence and compares it with HMRC's guidance. It never decides what qualifies. ${FINAL_WORD}`}</Text>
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

  useEffect(() => {
    load();
  }, [load]);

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
      <Tabs id="rd-claim-tabs">
        <TabList>
          <Tab>Projects</Tab>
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
