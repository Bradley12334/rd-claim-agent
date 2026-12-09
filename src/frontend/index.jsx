/**
 * Front end for the "R&D claim" project page, built with UI Kit.
 *
 * UI Kit only renders components from @forge/react (no <div> or <p>).
 * The button calls the backend resolver "testConfluenceWrite" through invoke().
 */
import React, { useState } from 'react';
import ForgeReconciler, { Text, LoadingButton, SectionMessage, Stack, Link, Code } from '@forge/react';
import { invoke } from '@forge/bridge';

const App = () => {
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState(null);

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
