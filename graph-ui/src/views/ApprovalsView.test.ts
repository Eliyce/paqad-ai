import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { ApprovalsPauseItem, ApprovalsPauseOption } from '../lib/dashboard-types';
import { PauseCard } from './ApprovalsView';

function option(over: Partial<ApprovalsPauseOption>): ApprovalsPauseOption {
  return {
    option_key: 'keep',
    label: 'Keep the spec',
    one_line_preview: 'Nothing changes.',
    trade_off: 'The gap stays.',
    stars: null,
    weakest: null,
    recommended_by: null,
    note: null,
    ...over,
  };
}

function draw(options: ApprovalsPauseOption[]): string {
  const item = {
    id: 'D-1',
    question: 'Change the rule?',
    context: 'The spec is frozen.',
    category: 'spec.change',
    requested_by: 'agent',
    created_at: '2026-01-01T00:00:00.000Z',
    recommendation: null,
    bar_note: null,
    retries: 0,
    compare: [],
    options,
  } as unknown as ApprovalsPauseItem;
  return renderToStaticMarkup(createElement(PauseCard, { item, onResolved: () => undefined }));
}

describe('the card of a waiting question', () => {
  it('shows the exact spec lines inside the option that writes them', () => {
    const html = draw([
      option({}),
      option({
        option_key: 'change',
        label: 'Change the rule',
        spec_edits: [{ heading: '## Rules', before: 'FR-1:  old', after: 'FR-1: new' }],
      }),
    ]);
    const [keep, change] = html.split('<button').slice(1);
    expect(keep).toContain('Keep the spec');
    expect(keep).not.toContain('the spec: ');
    expect(change).toContain('Removes from the spec: FR-1:  old');
    expect(change).toContain('Writes into the spec: FR-1: new');
    expect(change).toContain('whitespace-pre-wrap');
  });

  it('draws an option from an older server that sends no spec lines', () => {
    const html = draw([option({})]);
    expect(html).toContain('Keep the spec');
    expect(html).not.toContain('from the spec: ');
  });
});
