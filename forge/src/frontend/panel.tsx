import ForgeReconciler, { Heading, Inline, Link, Lozenge, Spinner, Stack, Text } from '@forge/react';
import { invoke } from '@forge/bridge';
import React, { useEffect, useState } from 'react';

import { TABIBU_WEB_URL, lastUpdateText, panelCopy } from './panel-copy';
import { panelView, type PanelView } from './panel-view';

type GetPanelResponse = { ok: true; property: unknown } | { ok: false };

function Panel() {
  const [view, setView] = useState<PanelView | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = (await invoke<GetPanelResponse>('getPanel')) as GetPanelResponse;
        if (!cancelled) {
          setView(res.ok ? panelView(res.property, new Date()) : { kind: 'none' });
        }
      } catch {
        if (!cancelled) {
          setView({ kind: 'none' });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!view) {
    return <Spinner />;
  }

  if (view.kind === 'none') {
    return <Text>{panelCopy.notMirrored}</Text>;
  }

  return (
    <Stack space="space.200">
      <Inline space="space.100">
        <Heading size="small">{view.title}</Heading>
        {view.synthetic ? <Lozenge>{panelCopy.demoData}</Lozenge> : null}
      </Inline>
      <Text>{panelCopy.mirroredNote}</Text>
      {view.timeline.length > 0 ? (
        <Stack space="space.100">
          {view.timeline.map((row, index) => (
            <Inline key={index} space="space.100">
              <Text>{row.label}</Text>
              <Text>{row.when}</Text>
            </Inline>
          ))}
        </Stack>
      ) : (
        <Text>{panelCopy.emptyTimeline}</Text>
      )}
      <Text color="color.text.subtle">{lastUpdateText(view.updated)}</Text>
      <Link href={TABIBU_WEB_URL}>
        {panelCopy.openInTabibu}
      </Link>
    </Stack>
  );
}

ForgeReconciler.render(<Panel />);
