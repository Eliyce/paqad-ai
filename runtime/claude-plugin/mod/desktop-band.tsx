import type { Elements } from 'claude-code';

import {
  CHANGE_CLOSED,
  CLOSED_WORDS,
  DELIVERY_MISSING,
  CLOSE_MENU_QUESTION,
  FEATURE_WORDS,
  HIDDEN_WORDS,
  NEEDS_YOU_WORDS,
  READY_WORDS,
  flagLabel,
  identityText,
  type DesktopBand,
  type IdentityView,
  type SignoffAction,
} from './desktop-view';
import { SUBAGENT_PREFIX } from './agents';
import { SIGNAL, lightColor, signalColor } from './palette';
import { liveHeadline, miniStages, strip } from './strip';

type D = Elements['desktop'];

export interface BandActions {
  ledger: () => void;
  flags: () => void;
  decisions: () => void;
  minimise: () => void;
  expand: () => void;
  close: () => void;
  closeNow: () => void;
  hideAlways: () => void;
  cancel: () => void;
  show: () => void;
  signoff: (action: SignoffAction, surface?: unknown) => void;
  journey?: (button: 'Resume' | 'Commit', prompt?: string | null) => void;
}

type CardBand = Extract<DesktopBand, { kind: 'feature' | 'ready-feature' }>;

function brand(ui: D) {
  const { Text } = ui;
  return <Text weight="semibold">paqad</Text>;
}

function controls(ui: D, actions: BandActions, minimised: boolean) {
  const { Button } = ui;
  return [
    <Button dimColor key="paqad-ledger" onPress={actions.ledger}>
      Ledger
    </Button>,
    minimised ? (
      <Button plain dimColor key="paqad-expand" onPress={actions.expand}>
        ⤢
      </Button>
    ) : (
      <Button plain dimColor key="paqad-minimise" onPress={actions.minimise}>
        −
      </Button>
    ),
    <Button plain dimColor key="paqad-close" onPress={actions.close}>
      ×
    </Button>,
  ];
}

function flags(ui: D, count: number, actions: BandActions) {
  const { Button } = ui;
  if (count === 0) return [];
  return [
    <Button plain dimColor key="paqad-flags" onPress={actions.flags}>
      {flagLabel(count)}
    </Button>,
  ];
}

function identityRow(ui: D, identity: IdentityView, actions: BandActions) {
  const { Box, Text } = ui;
  return (
    <Box key="paqad-identity" flexDirection="row" alignItems="center" columnGap="sm">
      <Text wrap="truncate-end">
        {brand(ui)}
        <Text size="footnote" dimColor>
          {identityText(identity)}
        </Text>
      </Text>
      <Box flexGrow={1} />
      {identity.cost ? (
        <Text key="paqad-cost" size="footnote" dimColor>
          {identity.cost}
        </Text>
      ) : null}
      {flags(ui, identity.flags, actions)}
      {controls(ui, actions, false)}
    </Box>
  );
}

function closeMenu(ui: D, actions: BandActions) {
  const { Box, Text, Button } = ui;
  return (
    <Box key="paqad-close-menu" flexDirection="row" alignItems="center" columnGap="sm">
      <Text size="footnote">{CLOSE_MENU_QUESTION}</Text>
      <Button key="paqad-close-now" onPress={actions.closeNow}>
        Close for now
      </Button>
      <Button key="paqad-close-always" onPress={actions.hideAlways}>
        Hide always
      </Button>
      <Button plain dimColor key="paqad-close-cancel" onPress={actions.cancel}>
        Cancel
      </Button>
    </Box>
  );
}

function messageRow(ui: D, band: CardBand, tick: number) {
  const { Text, Svg } = ui;
  const headline = band.headline;
  if (headline.live) {
    const subagent = headline.text.startsWith(SUBAGENT_PREFIX);
    const drawn = liveHeadline({
      columns: band.strip.columns,
      signal: headline.signal,
      text: subagent ? headline.text.slice(SUBAGENT_PREFIX.length) : headline.text,
      ...(subagent ? { tag: 'SUBAGENT' } : {}),
      note: headline.note,
      clock: headline.clock,
      ...(band.strip.clockMs === undefined ? {} : { clockMs: band.strip.clockMs }),
    });
    return <Svg key="paqad-message" source={drawn.source} alt={band.headlineAlt} />;
  }
  return (
    <Text key="paqad-message" wrap="truncate-end">
      <Text size="heading" color={lightColor(headline.signal, headline.live, tick)}>
        ●{' '}
      </Text>
      <Text size="heading" weight="semibold">
        {headline.text}
      </Text>
      {headline.note ? <Text size="footnote" dimColor>{`    ${headline.note}`}</Text> : null}
      {headline.live && headline.clock ? (
        <Text size="footnote" dimColor>{`    ${headline.clock}`}</Text>
      ) : null}
    </Text>
  );
}

function bodyRow(ui: D, band: CardBand, actions: BandActions) {
  const { Box, Text, Button } = ui;
  const line = (
    <Text key="paqad-gap" size="footnote" dimColor wrap="truncate-end">
      {band.activity[0] ?? band.headline.gap ?? ' '}
    </Text>
  );
  if (band.count === null) return line;
  return (
    <Box key="paqad-body" flexDirection="row" alignItems="center" columnGap="sm">
      <Box flexGrow={1} minWidth={0}>
        {line}
      </Box>
      <Box flexShrink={0}>
        <Button plain dimColor key="paqad-decision-count" onPress={actions.decisions}>
          {band.count}
        </Button>
      </Box>
    </Box>
  );
}

function signoffButton(ui: D, band: CardBand, actions: BandActions, last: boolean) {
  const { Box, Button } = ui;
  const view = band.signoff;
  if (!view?.action || !view.label) return null;
  const action = view.action;
  return (
    <Box key="paqad-signoff" position="absolute" top={0} right={last ? 1 : 2}>
      <Button
        key="paqad-signoff-button"
        onPress={(press) => actions.signoff(action, press.surface)}
      >
        {view.label}
      </Button>
    </Box>
  );
}

function resumeButton(ui: D, band: CardBand, actions: BandActions) {
  const { Button } = ui;
  const resume = band.resume;
  if (!resume || !actions.journey) return null;
  return (
    <Button
      bordered
      key="paqad-usage-resume"
      onPress={() => actions.journey?.('Resume', resume.prompt)}
    >
      {resume.label}
    </Button>
  );
}

function stripRow(ui: D, band: CardBand, actions: BandActions) {
  const { Box, Svg } = ui;
  const sections = strip(band.strip).sections;
  return (
    <Box key="paqad-strip" flexDirection="row">
      {sections.map((cut) =>
        cut.grow ? (
          <Box key={`paqad-strip-${cut.id}`} flexGrow={1} minWidth={0}>
            <Svg source={cut.source} alt={band.stripAlts[cut.id]} />
            {signoffButton(ui, band, actions, sections.length === 1)}
          </Box>
        ) : (
          <Box key={`paqad-strip-${cut.id}`} flexShrink={0}>
            <Svg source={cut.source} alt={band.stripAlts[cut.id]} width={cut.px} />
          </Box>
        ),
      )}
      {resumeButton(ui, band, actions)}
    </Box>
  );
}

function minimisedRow(ui: D, band: CardBand, tick: number, actions: BandActions) {
  const { Box, Text, Svg } = ui;
  const view = band.minimised;
  return (
    <Box key="paqad-minimised" flexDirection="row" alignItems="center" columnGap="sm">
      <Text wrap="truncate-end">
        {brand(ui)}
        <Text size="footnote" dimColor>{`   ${FEATURE_WORDS}   `}</Text>
        <Text color={lightColor(view.light, view.live, tick)}>● </Text>
        <Text size="footnote">{view.text}</Text>
      </Text>
      <Svg source={miniStages(view.stages)} alt={`Stages: ${view.text}`} width={64} height={4} />
      <Box flexGrow={1} />
      {view.cost ? (
        <Text size="footnote" dimColor>
          {view.cost}
        </Text>
      ) : null}
      {controls(ui, actions, true)}
    </Box>
  );
}

function featureBand(ui: D, band: CardBand, tick: number, actions: BandActions) {
  const { Box } = ui;
  if (band.mode === 'minimised') {
    return (
      <Box key="paqad-band" flexDirection="column" rowGap="xs">
        {minimisedRow(ui, band, tick, actions)}
        {band.menu ? closeMenu(ui, actions) : null}
      </Box>
    );
  }
  return (
    <Box key="paqad-band" flexDirection="column" rowGap="xs">
      {identityRow(ui, band.identity, actions)}
      {band.menu ? closeMenu(ui, actions) : null}
      {messageRow(ui, band, tick)}
      {bodyRow(ui, band, actions)}
      {stripRow(ui, band, actions)}
      {estimateRow(ui, band)}
    </Box>
  );
}

function estimateRow(ui: D, band: CardBand) {
  const { Text } = ui;
  if (!band.estimate) return null;
  return (
    <Text key="paqad-estimate" size="footnote" dimColor wrap="truncate-end">
      {band.estimate}
    </Text>
  );
}

function closedBand(
  ui: D,
  band: Extract<DesktopBand, { kind: 'closed' | 'hidden' }>,
  actions: BandActions,
) {
  const { Box, Text, Button } = ui;
  return (
    <Box key="paqad-band" flexDirection="row" alignItems="center" columnGap="sm">
      <Text size="footnote">
        {brand(ui)}
        {band.needsYou ? (
          <Text color={SIGNAL.attention}>{`   ● ${NEEDS_YOU_WORDS}`}</Text>
        ) : (
          <Text dimColor>{`   ${band.kind === 'closed' ? CLOSED_WORDS : HIDDEN_WORDS}`}</Text>
        )}
      </Text>
      <Box flexGrow={1} />
      <Button plain dimColor key="paqad-show" onPress={actions.show}>
        Show
      </Button>
    </Box>
  );
}

function workflowBand(
  ui: D,
  band: Extract<DesktopBand, { kind: 'workflow' }>,
  tick: number,
  actions: BandActions,
) {
  const { Box, Text, Button } = ui;
  return (
    <Box key="paqad-band" flexDirection="row" alignItems="center" columnGap="sm">
      <Text wrap="truncate-end">
        {brand(ui)}
        <Text size="footnote" dimColor>{`   ${band.words}   `}</Text>
        {band.running ? (
          <Text color={lightColor('accent', true, tick)}>● </Text>
        ) : (
          <Text dimColor>● </Text>
        )}
        {band.running ? (
          <Text size="footnote">{`running · ${band.clock ?? '0:00'}`}</Text>
        ) : (
          <Text size="footnote" dimColor>
            idle
          </Text>
        )}
      </Text>
      <Box flexGrow={1} />
      <Text size="footnote" dimColor>
        {band.cost}
      </Text>
      <Button dimColor key="paqad-workflow-ledger" onPress={actions.ledger}>
        Ledger
      </Button>
    </Box>
  );
}

function unreadableBand(
  ui: D,
  band: Extract<DesktopBand, { kind: 'unreadable' }>,
  actions: BandActions,
) {
  const { Box, Text } = ui;
  return (
    <Box key="paqad-band" flexDirection="column" rowGap="xs">
      <Box key="paqad-identity" flexDirection="row" alignItems="center" columnGap="sm">
        <Text>{brand(ui)}</Text>
        <Box flexGrow={1} />
        {controls(ui, actions, false)}
      </Box>
      <Text wrap="truncate-end">
        <Text size="heading" color={SIGNAL.attention}>
          ●{' '}
        </Text>
        <Text size="heading" weight="semibold">
          {band.headline}
        </Text>
      </Text>
    </Box>
  );
}

function closedChangeBand(
  ui: D,
  band: Extract<DesktopBand, { kind: 'closed-change' }>,
  actions: BandActions,
) {
  const { Box, Text, Link, Button } = ui;
  return (
    <Box key="paqad-band" flexDirection="row" alignItems="center" columnGap="sm">
      <Text size="footnote" wrap="truncate-end">
        {brand(ui)}
        <Text dimColor>{`   ${CHANGE_CLOSED} · `}</Text>
        <Text weight="semibold">{band.word}</Text>
        {band.note ? <Text color={SIGNAL.caution}>{`   ▲ ${band.note}`}</Text> : null}
      </Text>
      <Box flexGrow={1} />
      {band.pr?.href ? (
        <Link href={band.pr.href}>{band.pr.text}</Link>
      ) : (
        <Text size="footnote">{`▲ ${DELIVERY_MISSING}`}</Text>
      )}
      <Button dimColor key="paqad-closed-ledger" onPress={actions.ledger}>
        Ledger
      </Button>
    </Box>
  );
}

function missingBand(ui: D, band: Extract<DesktopBand, { kind: 'missing' }>, actions: BandActions) {
  const { Box, Text } = ui;
  return (
    <Box key="paqad-band" flexDirection="column" rowGap="xs">
      <Box key="paqad-identity" flexDirection="row" alignItems="center" columnGap="sm">
        <Text>{brand(ui)}</Text>
        <Box flexGrow={1} />
        {controls(ui, actions, false)}
      </Box>
      <Text wrap="truncate-end">
        <Text color={SIGNAL.caution}>▲ </Text>
        <Text>{band.line}</Text>
      </Text>
      <Text size="footnote" dimColor wrap="truncate-end">
        {band.hint}
      </Text>
    </Box>
  );
}

type JourneyBand = Extract<DesktopBand, { kind: 'onboarding' }>;

function reviewDot(ui: D, band: JourneyBand) {
  const { Text } = ui;
  const signal = band.model.headline.signal;
  if (!band.model.review) return null;
  if (signal === 'muted') {
    return (
      <Text key="paqad-review-dot" size="footnote" dimColor>
        ●{' '}
      </Text>
    );
  }
  return (
    <Text key="paqad-review-dot" size="footnote" color={signalColor(signal)}>
      ●{' '}
    </Text>
  );
}

function journeyStrip(band: JourneyBand) {
  return strip({
    columns: band.columns,
    stages: band.model.marks,
    stageValue: band.model.value,
    seats: null,
    chief: 'waiting',
    tableValue: '',
    deliveryValue: '',
    deliveryTone: 'ink',
    deliveryFigures: null,
  });
}

function onboardingBand(ui: D, band: JourneyBand, actions: BandActions) {
  const { Box, Text, Svg, Button } = ui;
  const model = band.model;
  const press = model.button;
  return (
    <Box key="paqad-band" flexDirection="column" rowGap="xs">
      <Box key="paqad-identity" flexDirection="row" alignItems="center" columnGap="sm">
        <Text wrap="truncate-end">
          {brand(ui)}
          <Text size="footnote" dimColor>{`   ${model.word}   `}</Text>
          {reviewDot(ui, band)}
          <Text size="footnote">{model.headline.text}</Text>
        </Text>
        <Box flexGrow={1} />
        <Button dimColor key="paqad-ledger" onPress={actions.ledger}>
          Ledger
        </Button>
      </Box>
      <Box key="paqad-strip" flexDirection="row" alignItems="center" columnGap="sm">
        {journeyStrip(band).sections.map((cut) => (
          <Box key={`paqad-strip-${cut.id}`} flexGrow={cut.grow ? 1 : 0} minWidth={0}>
            <Svg source={cut.source} alt={model.alt} />
          </Box>
        ))}
        {press && actions.journey ? (
          <Button
            bordered
            key="paqad-journey-button"
            onPress={() => actions.journey?.(press, model.prompt)}
          >
            {press}
          </Button>
        ) : null}
      </Box>
      {model.eta.eta && model.eta.etaInNote ? (
        <Text key="paqad-eta" size="footnote" dimColor>
          {model.eta.eta}
        </Text>
      ) : null}
      {model.gaps.map((gap, at) =>
        model.review ? (
          <Text
            key={`paqad-gap-${gap.stage}-${gap.code}-${at}`}
            size="footnote"
            wrap="truncate-end"
          >
            {`▲ ${gap.footnote}`}
          </Text>
        ) : (
          <Text key={`paqad-gap-${gap.code}`} size="footnote">
            {`▲ ${gap.footnote} ${gap.next_action}`}
          </Text>
        ),
      )}
      {model.leads ? (
        <Text key="paqad-journey-leads" size="footnote" dimColor>
          {model.leads}
        </Text>
      ) : null}
      {model.note ? (
        <Text key="paqad-journey-note" size="footnote" dimColor>
          {model.note}
        </Text>
      ) : null}
    </Box>
  );
}

export function drawDesktopBand(ui: D, band: DesktopBand, tick: number, actions: BandActions) {
  const { Text } = ui;
  switch (band.kind) {
    case 'none':
      return null;
    case 'onboarding':
      return onboardingBand(ui, band, actions);
    case 'ready':
      return (
        <Text key="paqad-band">
          {brand(ui)}
          <Text size="footnote" dimColor>{`   ${READY_WORDS}`}</Text>
        </Text>
      );
    case 'unreadable':
      return unreadableBand(ui, band, actions);
    case 'missing':
      return missingBand(ui, band, actions);
    case 'closed-change':
      return closedChangeBand(ui, band, actions);
    case 'workflow':
      return workflowBand(ui, band, tick, actions);
    case 'closed':
    case 'hidden':
      return closedBand(ui, band, actions);
    case 'scope-row':
      return (
        <Text key="paqad-band" wrap="truncate-end">
          {brand(ui)}
          <Text size="footnote">{`   ${band.word}`}</Text>
          {band.words ? <Text size="footnote" dimColor>{` · ${band.words}`}</Text> : null}
        </Text>
      );
    case 'feature':
    case 'ready-feature':
      return featureBand(ui, band, tick, actions);
  }
}
