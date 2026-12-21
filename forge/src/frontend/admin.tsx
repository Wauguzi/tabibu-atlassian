import ForgeReconciler, { Code, Heading, LoadingButton, SectionMessage, Spinner, Stack, Text } from '@forge/react';
import { invoke } from '@forge/bridge';
import React, { useEffect, useState } from 'react';

import { adminCopy, connectBodyText, createdReusedLine, demoStartedLine } from './admin-copy';

interface StatusResponse {
  ok: true;
  paired: boolean;
  setUp: boolean;
}

type SetUpResponse =
  | { ok: true; created: string[]; reused: string[] }
  | { ok: false; reason: string };

type ConnectResponse =
  | { ok: true; url: string; cloudId: string; secret: string }
  | { ok: false; reason: 'notAdmin' };

type StartDemoResponse = { ok: true; events: number } | { ok: false; reason: 'notAdmin' | 'running' };

type BusyAction = 'setUp' | 'startDemo' | 'connect';

interface SectionFeedback {
  appearance: 'success' | 'warning' | 'error';
  text: string;
}

interface Pairing {
  url: string;
  cloudId: string;
  secret: string;
}

function AdminPage() {
  const [status, setStatus] = useState<StatusResponse | undefined>(undefined);
  const [busy, setBusy] = useState<BusyAction | undefined>(undefined);
  const [setUpFeedback, setSetUpFeedback] = useState<SectionFeedback | undefined>(undefined);
  const [demoFeedback, setDemoFeedback] = useState<SectionFeedback | undefined>(undefined);
  const [connectFeedback, setConnectFeedback] = useState<SectionFeedback | undefined>(undefined);
  const [pairing, setPairing] = useState<Pairing | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let res: StatusResponse;
      try {
        res = (await invoke<StatusResponse>('getStatus')) as StatusResponse;
      } catch {
        res = { ok: true, paired: false, setUp: false };
        setSetUpFeedback({ appearance: 'error', text: adminCopy.genericError });
      }
      if (!cancelled) {
        setStatus(res);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function runSetUp(): Promise<void> {
    setBusy('setUp');
    setSetUpFeedback(undefined);
    try {
      const res = (await invoke<SetUpResponse>('setUp')) as SetUpResponse;
      if (res.ok) {
        setStatus((prev) => (prev ? { ...prev, setUp: true } : prev));
        setSetUpFeedback({ appearance: 'success', text: createdReusedLine(res.created, res.reused) });
      } else {
        setSetUpFeedback({
          appearance: 'error',
          text: res.reason === 'notAdmin' ? adminCopy.notAdminError : res.reason,
        });
      }
    } catch {
      setSetUpFeedback({ appearance: 'error', text: adminCopy.genericError });
    } finally {
      setBusy(undefined);
    }
  }

  async function runDemo(): Promise<void> {
    setBusy('startDemo');
    setDemoFeedback(undefined);
    try {
      const res = (await invoke<StartDemoResponse>('startDemo')) as StartDemoResponse;
      if (res.ok) {
        setDemoFeedback({ appearance: 'success', text: demoStartedLine(res.events) });
      } else if (res.reason === 'running') {
        setDemoFeedback({ appearance: 'warning', text: adminCopy.demoRunningWarning });
      } else {
        setDemoFeedback({ appearance: 'error', text: adminCopy.notAdminError });
      }
    } catch {
      setDemoFeedback({ appearance: 'error', text: adminCopy.genericError });
    } finally {
      setBusy(undefined);
    }
  }

  async function runConnect(): Promise<void> {
    setBusy('connect');
    setConnectFeedback(undefined);
    setPairing(undefined);
    try {
      const res = (await invoke<ConnectResponse>('connect')) as ConnectResponse;
      if (res.ok) {
        setPairing({ url: res.url, cloudId: res.cloudId, secret: res.secret });
        setStatus((prev) => (prev ? { ...prev, paired: true } : prev));
      } else {
        setConnectFeedback({ appearance: 'error', text: adminCopy.notAdminError });
      }
    } catch {
      setConnectFeedback({ appearance: 'error', text: adminCopy.genericError });
    } finally {
      setBusy(undefined);
    }
  }

  if (!status) {
    return <Spinner />;
  }

  const anyBusy = busy !== undefined;
  return (
    <Stack space="space.300">
      <Text>{adminCopy.intro}</Text>
      <Heading size="small">{adminCopy.setUpHeading}</Heading>
      <Text>{adminCopy.setUpBody}</Text>
      <LoadingButton
        appearance={status.setUp ? 'default' : 'primary'}
        isDisabled={anyBusy}
        isLoading={busy === 'setUp'}
        onClick={() => {
          void runSetUp();
        }}
      >
        {status.setUp ? adminCopy.setUpAgainButton : adminCopy.setUpButton}
      </LoadingButton>
      {setUpFeedback ? (
        <SectionMessage appearance={setUpFeedback.appearance}>{setUpFeedback.text}</SectionMessage>
      ) : null}
      <Heading size="small">{adminCopy.demoHeading}</Heading>
      <Text>{adminCopy.demoBody}</Text>
      <LoadingButton
        isDisabled={anyBusy || !status.setUp}
        isLoading={busy === 'startDemo'}
        onClick={() => {
          void runDemo();
        }}
      >
        {adminCopy.demoButton}
      </LoadingButton>
      {demoFeedback ? (
        <SectionMessage appearance={demoFeedback.appearance}>{demoFeedback.text}</SectionMessage>
      ) : null}
      <Heading size="small">{adminCopy.connectHeading}</Heading>
      <Text>{connectBodyText(status.paired)}</Text>
      <LoadingButton
        isDisabled={anyBusy}
        isLoading={busy === 'connect'}
        onClick={() => {
          void runConnect();
        }}
      >
        {adminCopy.connectButton}
      </LoadingButton>
      {connectFeedback ? (
        <SectionMessage appearance={connectFeedback.appearance}>{connectFeedback.text}</SectionMessage>
      ) : null}
      {pairing ? (
        <Stack space="space.100">
          <SectionMessage appearance="warning">{adminCopy.connectSecretWarning}</SectionMessage>
          <Text>{adminCopy.urlLabel}</Text>
          <Code>{pairing.url}</Code>
          <Text>{adminCopy.cloudIdLabel}</Text>
          <Code>{pairing.cloudId}</Code>
          <Text>{adminCopy.secretLabel}</Text>
          <Code>{pairing.secret}</Code>
        </Stack>
      ) : null}
    </Stack>
  );
}

ForgeReconciler.render(<AdminPage />);
