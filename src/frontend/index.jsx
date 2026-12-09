/**
 * Front end for the "R&D claim" project page, built with UI Kit.
 *
 * UI Kit only renders components from @forge/react (no <div> or <p>).
 * When the page opens it calls the backend resolver "checkAccess" through
 * invoke(), which asks for the user's permission if the app needs it.
 * The button calls the resolver "testConfluenceWrite".
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Text, LoadingButton, SectionMessage, Stack, Link, Code } from '@forge/react';
import { invoke } from '@forge/bridge';

const App = () => {
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState(null);
  const [access, setAccess] = useState(null);

  // Check once, when the page opens, that the app can read this Jira space as the user.
  useEffect(() => {
    invoke('checkAccess')
      .then(setAccess)
      .catch((err) => setAccess({ ok: false, error: String(err?.message || err) }));
  }, []);

  // Runs the Confluence write test and keeps whatever comes back for display.
  const runTest = async () => {
    setRunning(true);
    setResult(null);
    try {
      setResult(await invoke('testConfluenceWrite'));
    } catch (err) {
      setResult({ ok: false, attempts: [{ mode: 'invoke', step: 'call resolver', error: String(err?.message || err) }] });
    } finally {
      setRunning(false);
    }
  };

  return (
    <Stack space="space.200">
      {access && access.ok && <Text>{`The R&D Claim Agent can read Jira space ${access.projectKey} as you.`}</Text>}
      {access && !access.ok && (
        <SectionMessage appearance="warning" title="The app can't read this space yet">
          <Text>{access.error}</Text>
        </SectionMessage>
      )}
      <Text>
        Test build. The button creates a page called "Spike test" in Confluence space FL, to check
        that this app can write to Confluence from Jira.
      </Text>
      <LoadingButton appearance="primary" isLoading={running} onClick={runTest}>
        Test Confluence write
      </LoadingButton>

      {result && result.ok && (
        <SectionMessage appearance="success" title="Confluence write works">
          <Text>
            Created "{result.page?.title}" as {result.mode === 'asUser' ? 'you (asUser)' : 'the app (asApp)'}.
          </Text>
          {result.page?.url && (
            <Link href={result.page.url} openNewTab>
              Open the page
            </Link>
          )}
        </SectionMessage>
      )}

      {result && !result.ok && (
        <SectionMessage appearance="error" title="Confluence write failed">
          <Text>Copy everything below into Claude.</Text>
          {(result.attempts || []).map((a, i) => (
            <Code key={i}>{`${a.mode} | ${a.step || ''} | ${a.status || ''} | ${a.error || ''}`}</Code>
          ))}
        </SectionMessage>
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
