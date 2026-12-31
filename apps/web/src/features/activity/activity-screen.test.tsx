/**
 * Tests for `ActivityScreen` (D55-D60, tracer-bullet).
 *
 * Covers:
 *   - D211 / D212 edge branches: loading, error, empty, populated
 *   - D55 default window (30d) when ?window= absent
 *   - D56 source filter chip click drives the URL + refetch
 *   - D58 undo state rendering — available / executed / expired /
 *     unavailable each map to the right affordance
 *   - D59 stats header renders the verb-aggregated counts
 *   - Pure helper (relativeTime) bucket boundaries
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { renderToString } from 'react-dom/server';
import { hydrateRoot } from 'react-dom/client';

import {
  addFetchHandlers,
  installFetchStub,
  jsonOk,
  jsonServerError,
  resetFetchStub,
} from '@/test/fetch-stub';
import { QueryClient } from '@tanstack/react-query';
import { createTestQueryClient, QueryWrapper } from '@/test/query-wrapper';
import { activityKeys } from './api/query-keys';
import { tokens, useUiStore } from '@declutrmail/shared';
import { WS2_COPY } from '@declutrmail/shared/copy/launch';
import {
  absoluteTime,
  activityActionDot,
  activityDayLabel,
  activityResultColor,
  activityRowTime,
  activityUndoRecoveryHelp,
  ActivityScreen,
  formatExpiry,
  windowToLabel,
} from './activity-screen';
import type { ActivityRowWire, ActivityStatsWire } from '@/lib/api/activity';
import type { ActionRecoveryPreviewResult } from '@/lib/api/actions';

const { trackMock, authState } = vi.hoisted(() => ({
  trackMock: vi.fn(),
  authState: { activeMailboxId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
}));
vi.mock('@/lib/posthog', () => ({ track: trackMock }));

vi.mock('@/features/auth/auth-provider', () => ({
  useOptionalAuth: () => ({
    me: { activeMailboxId: authState.activeMailboxId },
  }),
  getActiveMailboxEmail: () => 'active+mailbox@example.com',
}));

const NOW = new Date('2026-05-25T08:00:00Z').getTime();

// next/navigation shim — the screen reads useSearchParams + uses
// native history replacement to drive filter URL state. Deferred snapshots model navigation lag.
const replaceMock = vi.fn();
let currentSearch = '';
let lastSyncedSearch: string | undefined;
const nativeReplaceState = window.history.replaceState.bind(window.history);
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: replaceMock }),
  useSearchParams: () => {
    if (lastSyncedSearch !== currentSearch) {
      lastSyncedSearch = currentSearch;
      nativeReplaceState(null, '', `/activity${currentSearch ? `?${currentSearch}` : ''}`);
    }
    return new URLSearchParams(currentSearch);
  },
}));

const STATS_BASE: ActivityStatsWire = {
  archived: 12,
  unsubscribed: 4,
  kept: 3,
  later: 1,

  deleted: 0,
  followupsDismissed: 0,
  needsAttention: 0,
  noisePreventedPerMonth: null,
};

/**
 * The full `GET /api/activity` envelope meta, as the BE actually sends
 * it (`activity.controller.ts:243-254` always populates all ten keys).
 *
 * Every stub spreads this instead of hand-listing a subset. Partial
 * metas used to pass because `fetchActivity` cast the meta; it now
 * Zod-parses at the boundary, so a fixture that omits `allTimeStats`
 * is a fixture asserting a wire shape that never existed.
 */
const META_BASE = {
  pagination: { nextCursor: null, hasMore: false, limit: 25 },
  stats: STATS_BASE,
  allTimeStats: STATS_BASE,
  window: '30d',
  source: 'all',
  verbs: [],
  senderQuery: '',
  dateFrom: null,
  dateTo: null,
  outcomes: [],
};

function row(partial: Partial<ActivityRowWire>): ActivityRowWire {
  return {
    id: partial.id ?? 'a-1',
    occurredAt: partial.occurredAt ?? new Date(NOW - 1 * 60 * 60 * 1000).toISOString(),
    source: partial.source ?? 'manual',
    action: partial.action ?? 'archive',
    affectedCount: partial.affectedCount ?? 1,
    sender:
      partial.sender === undefined
        ? {
            senderKey: 'sk-1',
            displayName: 'Sender One',
            email: 'one@example.com',
            domain: 'example.com',
            brandMark: false,
          }
        : partial.sender,
    rule: partial.rule ?? null,
    feedbackRating: partial.feedbackRating ?? null,
    undoState: partial.undoState ?? { kind: 'unavailable' },
    executionState: partial.executionState ?? null,
    reviewOutcome: partial.reviewOutcome ?? null,
    ...(partial.combinedUnsubscribe ? { combinedUnsubscribe: true } : {}),
    ...(partial.connectedApp ? { connectedApp: partial.connectedApp } : {}),
    ...(partial.actingApp ? { actingApp: partial.actingApp } : {}),
    ...(partial.undoneByApp ? { undoneByApp: partial.undoneByApp } : {}),
  };
}

const WEEKLY_ZERO = {
  window: '7d',
  from: '2026-05-18T08:00:00.000Z',
  to: '2026-05-25T08:00:00.000Z',
  completed: 0,
  skipped: 0,
  failed: 0,
  recovered: 0,
  protected: 0,
};

function renderScreen() {
  // Appended, so a test's own weekly handler (registered first) wins.
  addFetchHandlers([
    {
      method: 'GET',
      path: '/api/activity/weekly-review',
      respond: () => jsonOk({ data: WEEKLY_ZERO }),
    },
  ]);
  const client = createTestQueryClient();
  const utils = render(
    <QueryWrapper client={client}>
      <ActivityScreen />
    </QueryWrapper>,
  );
  // Expose the client so tests can force cache effects (e.g. a
  // background refetch) that have no DOM trigger in happy-dom.
  return { ...utils, client };
}

/** Every filter lives behind the one header button. */
async function openFilters(): Promise<HTMLElement> {
  await userEvent.click(await screen.findByRole('button', { name: /^Filter/ }));
  return screen.findByRole('dialog', { name: 'Activity filters' });
}

beforeEach(() => {
  installFetchStub([]);
  replaceMock.mockReset();
  trackMock.mockReset();
  authState.activeMailboxId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  currentSearch = '';
  lastSyncedSearch = undefined;
  vi.spyOn(window.history, 'replaceState').mockImplementation((data, unused, url) => {
    nativeReplaceState(data, unused, url);
    replaceMock(`${window.location.pathname}${window.location.search}${window.location.hash}`);
  });
});
afterEach(() => {
  resetFetchStub();
  vi.restoreAllMocks();
});

describe('ActivityScreen — edge states', () => {
  it('shows loading skeleton while the fetch is in-flight', () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => new Promise<Response>(() => {}),
      },
    ]);
    renderScreen();
    // The status region is the loading skeleton wrapper.
    expect(screen.getAllByRole('status').length).toBeGreaterThan(0);
  });

  it('renders a recoverable alert on 500 and retries the request from a 44px CTA', async () => {
    let requests = 0;
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => {
          requests += 1;
          return requests === 1
            ? jsonServerError()
            : jsonOk({
                data: [],
                meta: META_BASE,
              });
        },
      },
    ]);
    renderScreen();
    const alert = await screen.findByRole('alert');
    expect(
      within(alert).getByRole('heading', { name: /couldn[’']t load your activity/i }),
    ).toBeInTheDocument();

    const retry = within(alert).getByRole('button', { name: 'Try again' });
    expect(retry).toHaveStyle({ minHeight: '44px' });
    await userEvent.click(retry);

    await waitFor(() =>
      expect(
        screen.getByRole('heading', { name: /no activity in the last 30 days/i }),
      ).toBeInTheDocument(),
    );
    expect(requests).toBe(2);
  });

  it('keeps filter context on a controller validation 400 and resets its date', async () => {
    currentSearch = 'date_from=2026-05-20&source=manual&group=sender';
    let requests = 0;
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => {
          requests += 1;
          return new Response(
            JSON.stringify({
              error: {
                code: 'BAD_REQUEST',
                message: 'date_from must be a valid ISO-8601 date.',
              },
            }),
            {
              status: 400,
              headers: { 'content-type': 'application/json' },
            },
          );
        },
      },
    ]);
    renderScreen();

    const alert = await screen.findByRole('alert');
    expect(
      within(alert).getByRole('heading', { name: /check your activity filters/i }),
    ).toBeInTheDocument();
    // The header and the active filters stay mounted around the error.
    expect(screen.getByRole('heading', { level: 1, name: 'Activity' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove filter: Manual' })).toBeInTheDocument();

    const reset = within(alert).getByRole('button', { name: 'Reset filters' });
    expect(reset).toHaveStyle({ minHeight: '44px' });
    expect(within(alert).queryByRole('button', { name: 'Try again' })).toBeNull();
    await userEvent.click(reset);

    expect(replaceMock).toHaveBeenCalledWith('/activity?source=manual&group=sender');
    expect(requests).toBe(1);
  });

  it('blocks a malformed deep link until reset, then fetches clean filters on rerender', async () => {
    currentSearch = 'date_from=not-a-date&source=manual&group=sender';
    const requestedUrls: URL[] = [];
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: (_req, url) => {
          requestedUrls.push(url);
          return jsonOk({
            data: [row({})],
            meta: { ...META_BASE, source: 'manual' },
          });
        },
      },
    ]);
    const view = renderScreen();

    const alert = await screen.findByRole('alert');
    expect(
      within(alert).getByRole('heading', { name: /check your activity filters/i }),
    ).toBeInTheDocument();
    expect(requestedUrls).toHaveLength(0);
    const filterDialog = await openFilters();
    expect(within(filterDialog).getByRole('button', { name: 'Manual' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(filterDialog).getByRole('button', { name: 'Group by sender' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await userEvent.click(within(alert).getByRole('button', { name: 'Reset filters' }));
    expect(replaceMock).toHaveBeenCalledWith('/activity?source=manual&group=sender');
    expect(requestedUrls).toHaveLength(0);

    // next/navigation owns the real URL update. Mirror that transition in
    // the test and rerender with the same query client so the disabled query
    // becomes enabled without losing its cache identity.
    currentSearch = 'source=manual&group=sender';
    view.rerender(
      <QueryWrapper client={view.client}>
        <ActivityScreen />
      </QueryWrapper>,
    );

    await waitFor(() => expect(requestedUrls).toHaveLength(1));
    expect(requestedUrls[0]!.searchParams.get('source')).toBe('manual');
    expect(requestedUrls[0]!.searchParams.has('date_from')).toBe(false);
    expect(requestedUrls[0]!.searchParams.has('date_to')).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(await screen.findByText('Sender One')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove filter: Manual' })).toBeInTheDocument();
  });

  it('blocks a reversed valid date range before making an API request', async () => {
    currentSearch = 'date_from=2026-05-20&date_to=2026-05-01';
    let requests = 0;
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => {
          requests += 1;
          return jsonOk({ data: [], meta: META_BASE });
        },
      },
    ]);
    renderScreen();

    const alert = await screen.findByRole('alert');
    expect(
      within(alert).getByRole('heading', { name: /check your activity filters/i }),
    ).toBeInTheDocument();
    expect(requests).toBe(0);
  });

  it('fails closed on unknown or mixed outcome deep links', async () => {
    currentSearch = 'outcome=completed,unknown&source=autopilot';
    let requests = 0;
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => {
          requests += 1;
          return jsonOk({ data: [], meta: META_BASE });
        },
      },
    ]);
    renderScreen();

    const alert = await screen.findByRole('alert');
    expect(
      within(alert).getByRole('heading', { name: /check your activity filters/i }),
    ).toBeInTheDocument();
    expect(requests).toBe(0);
    await userEvent.click(within(alert).getByRole('button', { name: 'Reset filters' }));
    expect(replaceMock).toHaveBeenCalledWith('/activity?source=autopilot');
  });

  it('hides cached rows, export data, and bulk actions when a raw date becomes malformed', async () => {
    currentSearch = 'source=manual';
    let requests = 0;
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => {
          requests += 1;
          return jsonOk({
            data: [
              row({
                undoState: {
                  kind: 'available',
                  token: 'filter-test',
                  expiresAt: '2099-01-01T00:00:00Z',
                },
              }),
            ],
            meta: { ...META_BASE, source: 'manual' },
          });
        },
      },
    ]);
    const view = renderScreen();

    expect(await screen.findByText('Sender One')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox', { name: /select activity row/i }));
    expect(screen.getByRole('region', { name: 'Bulk actions' })).toBeInTheDocument();
    await userEvent.click(screen.getByText('Help with Activity'));
    expect(screen.getByRole('button', { name: 'Export for support' })).toBeEnabled();
    expect(requests).toBe(1);

    currentSearch = 'date_from=still-not-a-date&source=manual';
    view.rerender(
      <QueryWrapper client={view.client}>
        <ActivityScreen />
      </QueryWrapper>,
    );

    await screen.findByRole('alert');
    expect(requests).toBe(1);
    expect(screen.queryByText('Sender One')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Activity summary' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Export for support' })).toBeDisabled();
  });

  it('does not mislabel a non-validation 4xx as a filter problem', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          new Response(
            JSON.stringify({
              error: { code: 'RATE_LIMITED', message: 'Too many requests' },
            }),
            {
              status: 429,
              headers: { 'content-type': 'application/json' },
            },
          ),
      },
    ]);
    renderScreen();

    const alert = await screen.findByRole('alert');
    expect(
      within(alert).getByRole('heading', { name: /couldn[’']t load your activity/i }),
    ).toBeInTheDocument();
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(within(alert).queryByRole('button', { name: 'Reset filters' })).toBeNull();
  });

  it('renders the empty state when the page is empty', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [],
            meta: META_BASE,
          }),
      },
    ]);
    renderScreen();
    await waitFor(() =>
      expect(
        screen.getByRole('heading', { name: /no activity in the last 30 days/i }),
      ).toBeInTheDocument(),
    );
  });
});

describe('ActivityScreen — what the numbers and rows admit to (QA-activity-20260918)', () => {
  it('distinguishes an unconfirmed unsubscribe from a failed request in the review list', async () => {
    currentSearch = 'window=30d&outcome=failed';
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({ action: 'unsubscribe_unconfirmed', affectedCount: 0 }),
              row({ id: 'a-2', action: 'unsubscribe_failed', affectedCount: 0 }),
            ],
            meta: {
              ...META_BASE,
              outcomes: ['failed'],
              stats: { ...STATS_BASE, needsAttention: 2 },
            },
          }),
      },
    ]);
    renderScreen();

    const uncertain = (await screen.findByText('Unsubscribe result unconfirmed')).closest('li')!;
    expect(uncertain).toHaveTextContent(
      'Check for new mail from this list before sending another request.',
    );
    expect(screen.getByText('Unsubscribe request failed').closest('li')).not.toHaveTextContent(
      'Check for new mail',
    );
    expect(screen.getByRole('button', { name: 'Remove filter: To review' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Review 2 items' })).toHaveAttribute(
      'href',
      '/activity?window=30d&outcome=failed',
    );
  });

  it('says what the stat tiles count, and links the review count to those records', async () => {
    currentSearch = 'window=90d';
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [row({ id: 'a-1' })],
            meta: { ...META_BASE, window: '90d', stats: { ...STATS_BASE, needsAttention: 6 } },
          }),
      },
    ]);
    renderScreen();

    expect(await screen.findByText(/Totals from every source/)).toBeInTheDocument();
    // Same window, narrowed to records needing review.
    expect(screen.getByRole('link', { name: 'Review 6 items' })).toHaveAttribute(
      'href',
      '/activity?window=90d&outcome=failed',
    );
  });

  /**
   * "No activity yet." is a claim about the whole mailbox, so it may only
   * be made when the wholly unfiltered all-time list is the one that came
   * back empty. The stats cannot back it: they do not count protection
   * toggles, undone actions, Observe dismissals or in-flight actions, all
   * of which are rows. ZERO stats are seeded throughout, so a regression
   * to a stats-based guess goes red here.
   */
  const ZERO = { ...STATS_BASE, archived: 0, unsubscribed: 0, kept: 0, later: 0 };
  const emptyPage = (meta: Record<string, unknown>) => [
    {
      method: 'GET' as const,
      path: '/api/activity',
      respond: () =>
        jsonOk({ data: [], meta: { ...META_BASE, stats: ZERO, allTimeStats: ZERO, ...meta } }),
    },
  ];

  it('says "no activity yet" only for the unfiltered all-time list', async () => {
    currentSearch = 'window=all';
    installFetchStub(emptyPage({ window: 'all' }));
    renderScreen();
    expect(await screen.findByRole('heading', { name: /no activity yet/i })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /show all activity/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Separate weekly overview' })).toBeNull();
    const support = screen.getByText('Help with Activity').closest('details');
    expect(support).not.toHaveAttribute('open');
    expect(
      screen.getByRole('button', { name: 'Export for support', hidden: true }),
    ).not.toBeVisible();
    await userEvent.click(screen.getByText('Help with Activity'));
    expect(screen.getByRole('button', { name: 'Export for support' })).toBeVisible();
  });

  it('names the window, and keeps the way out, when only the window is narrow', async () => {
    // Default 30-day window, all-zero stats: a mailbox whose whole history
    // is older protection toggles looks exactly like this.
    installFetchStub(emptyPage({}));
    renderScreen();
    expect(
      await screen.findByRole('heading', { name: /no activity in the last 30 days/i }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /no activity yet/i })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /show all activity/i })).toHaveAttribute(
      'href',
      '/activity?window=all',
    );
  });

  it.each([
    ['a sender search', 'window=all&sender_q=nobody', { window: 'all', senderQuery: 'nobody' }],
    ['an outcome filter', 'window=all&outcome=failed', { window: 'all', outcomes: ['failed'] }],
    ['a source filter', 'window=all&source=autopilot', { window: 'all', source: 'autopilot' }],
  ])('blames the filters, not the mailbox, under %s', async (_name, search, meta) => {
    currentSearch = search;
    installFetchStub(emptyPage(meta));
    renderScreen();
    expect(
      await screen.findByRole('heading', { name: /nothing matches these filters/i }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /no activity yet/i })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /show all activity/i })).toBeInTheDocument();
  });

  it('renders no control frame at all for a sender-less row with nothing to undo', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              {
                ...row({ id: 'a-account', action: 'keep', affectedCount: 0 }),
                sender: null,
              },
            ],
            meta: META_BASE,
          }),
      },
    ]);
    const { container } = renderScreen();
    await screen.findByText(/end of activity · 1 action shown/i);
    // The frame itself, not just its contents: an empty bordered capsule
    // had no link and no glyph either, and still rendered.
    expect(container.querySelector('[data-row-actions-frame]')).toBeNull();
  });

  it('renders no empty control on a row that has nothing to undo', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({
                id: 'a-protect',
                action: 'marked_protected',
                affectedCount: 0,
                undoState: { kind: 'unavailable' },
              }),
            ],
            meta: META_BASE,
          }),
      },
    ]);
    renderScreen();

    const gmail = await screen.findByRole('link', { name: 'Open Sender One in Gmail' });
    // The frame holds the Gmail link and nothing else: no spacer glyph, no
    // divider standing in front of a control that is not there.
    expect(gmail.closest('[data-row-actions-frame]')?.children).toHaveLength(1);
    expect(screen.queryByText('—')).not.toBeInTheDocument();
  });
});

describe('ActivityScreen — timeline (D57)', () => {
  it('groups rows under one header per day, newest first', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({ id: 't-1', occurredAt: new Date().toISOString() }),
              row({ id: 't-2', occurredAt: '2026-05-25T07:00:00.000Z', affectedCount: 212 }),
              row({ id: 't-3', occurredAt: '2026-05-25T05:30:00.000Z' }),
              row({ id: 't-4', occurredAt: '2026-05-24T23:00:00.000Z' }),
            ],
            meta: META_BASE,
          }),
      },
    ]);
    renderScreen();

    // No `me` in the cache → the user zone falls back to UTC.
    await screen.findByRole('heading', { level: 2, name: 'Today' });
    // History leads; weekly context is separate below the result list.
    expect(
      screen
        .getAllByRole('heading', { level: 2 })
        .map((el) => el.textContent)
        .filter((t) => t !== 'Last 7 days'),
    ).toEqual([
      'Today',
      expect.stringMatching(/^Mon, May 25/),
      expect.stringMatching(/^Sun, May 24/),
    ]);
    const may25 = screen.getByRole('region', { name: /^Mon, May 25/ });
    expect(within(may25).getAllByRole('listitem')).toHaveLength(2);
    // The row says the verb and the count the wire carries, then the clock.
    expect(within(may25).getByText('212 emails')).toBeInTheDocument();
    expect(within(may25).getByText('7:00 AM')).toBeInTheDocument();
    const weekly = screen.getByRole('region', { name: 'Separate weekly overview' });
    expect(may25.compareDocumentPosition(weekly) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      weekly.compareDocumentPosition(screen.getByText('Help with Activity')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(may25).getByText('5:30 AM')).toBeInTheDocument();
  });
});

describe('ActivityScreen — outcome filter (D246)', () => {
  it('offers the five outcomes in the Filter popover and writes ?outcome=', async () => {
    currentSearch = 'window=90d';
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({})], meta: { ...META_BASE, window: '90d' } }),
      },
    ]);
    renderScreen();

    await userEvent.click(await screen.findByRole('button', { name: /^Filter/ }));
    const outcomes = within(screen.getByRole('dialog', { name: 'Activity filters' })).getByRole(
      'group',
      { name: 'Result' },
    );
    expect(
      within(outcomes)
        .getAllByRole('button')
        .map((el) => el.textContent),
    ).toEqual([
      'Completed',
      'Dismissed by you',
      'To review',
      'Fixed on retry',
      'Skipped for Protected',
    ]);
    await userEvent.click(within(outcomes).getByRole('button', { name: 'Skipped for Protected' }));
    // The window the user was on is kept.
    expect(replaceMock).toHaveBeenLastCalledWith('/activity?window=90d&outcome=protected');
  });

  it('passes the outcome to the Activity API and shows it as a removable chip', async () => {
    currentSearch = 'window=7d&outcome=protected';
    let requested = '';
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: (_req, url) => {
          requested = url.search;
          return jsonOk({
            data: [],
            meta: { ...META_BASE, window: '7d', outcomes: ['protected'] },
          });
        },
      },
    ]);
    renderScreen();
    await waitFor(() => expect(requested).toContain('outcome=protected'));

    const active = await screen.findByRole('group', { name: 'Active filters' });
    await userEvent.click(
      within(active).getByRole('button', { name: 'Remove filter: Skipped for Protected' }),
    );
    expect(replaceMock).toHaveBeenLastCalledWith('/activity?window=7d');
  });
});

describe('ActivityScreen — Filter popover', () => {
  it('does not accept a first filter click until its server-rendered control is hydrated', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [], meta: META_BASE }),
      },
      {
        method: 'GET',
        path: '/api/activity/weekly-review',
        respond: () => jsonOk({ data: WEEKLY_ZERO }),
      },
    ]);
    const client = createTestQueryClient();
    client.setQueryData(activityKeys.list({}), {
      pages: [{ data: [], meta: META_BASE }],
      pageParams: [undefined],
    });
    client.setQueryData(activityKeys.weeklyReview(), WEEKLY_ZERO);
    const ui = (
      <QueryWrapper client={client}>
        <ActivityScreen />
      </QueryWrapper>
    );
    const container = document.createElement('div');
    container.innerHTML = renderToString(ui);
    document.body.append(container);
    const trigger = within(container).getByRole('button', { name: /^Filter/ });
    expect(trigger).toBeDisabled();
    const exportTrigger = within(container).getByRole('button', {
      name: 'Export for support',
      hidden: true,
    });
    expect(exportTrigger).toBeDisabled();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    let root: ReturnType<typeof hydrateRoot> | undefined;
    try {
      await act(async () => {
        root = hydrateRoot(container, ui);
      });
      expect(within(container).getByRole('button', { name: /^Filter/ })).toBe(trigger);
      await waitFor(() => expect(trigger).toBeEnabled());
      expect(exportTrigger).toBeEnabled();
      await userEvent.click(trigger);
      expect(
        await within(container).findByRole('dialog', { name: 'Activity filters' }),
      ).toBeVisible();
      expect(trigger).toHaveAttribute('aria-expanded', 'true');
    } finally {
      await act(async () => root?.unmount());
      container.remove();
      client.clear();
    }
  });

  it('keeps every filter behind the one button until it is opened', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({})], meta: META_BASE }),
      },
    ]);
    renderScreen();
    const trigger = await screen.findByRole('button', { name: /^Filter/ });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Autopilot' })).toBeNull();

    const dialog = await openFilters();
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(
      within(dialog)
        .getAllByRole('group')
        .map((el) => el.getAttribute('aria-label')),
    ).toEqual(['Source', 'Result', 'Time', 'View']);
  });

  it('keeps keyboard focus inside the desktop filter dialog', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({})], meta: META_BASE }),
      },
    ]);
    renderScreen();
    const dialog = await openFilters();
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    const focusable = [
      ...dialog.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href]'),
    ];
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    expect(first).toBeDefined();
    expect(last).toBeDefined();
    expect(last).not.toBe(first);
    last!.focus();
    await userEvent.tab();
    expect(first).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(last).toHaveFocus();
    await userEvent.click(within(dialog).getByRole('button', { name: 'View results' }));
    expect(screen.queryByRole('dialog', { name: 'Activity filters' })).toBeNull();
    expect(screen.getByRole('button', { name: /^Filter/ })).toHaveFocus();
  });

  it('closes on Escape, returning focus to the button, and on an outside click', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({})], meta: META_BASE }),
      },
    ]);
    renderScreen();
    await openFilters();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Activity filters' })).toBeNull();
    expect(screen.getByRole('button', { name: /^Filter/ })).toHaveFocus();

    await openFilters();
    await userEvent.click(screen.getByText('Sender One'));
    expect(screen.queryByRole('dialog', { name: 'Activity filters' })).toBeNull();
  });
});

describe('ActivityScreen — active filters', () => {
  it('renders no filter row at the defaults', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({})], meta: META_BASE }),
      },
    ]);
    renderScreen();
    await screen.findByText('Sender One');
    expect(screen.queryByRole('group', { name: 'Active filters' })).toBeNull();
  });

  it('Clear resets every filter but keeps the sender search and grouping', async () => {
    currentSearch =
      'window=7d&source=autopilot&verb=archive&outcome=failed&sender_q=acme&group=sender';
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({})], meta: META_BASE }),
      },
    ]);
    renderScreen();

    const active = await screen.findByRole('group', { name: 'Active filters' });
    expect(
      within(active)
        .getAllByRole('button')
        .map((el) => el.getAttribute('aria-label') ?? el.textContent),
    ).toEqual([
      'Remove filter: Autopilot',
      'Remove filter: Archived',
      'Remove filter: To review',
      'Remove filter: Last 7 days',
      'Clear',
    ]);
    // The button counts the same set the row names.
    expect(screen.getByRole('button', { name: /^Filter/ })).toHaveTextContent('4');

    await userEvent.click(within(active).getByRole('button', { name: 'Clear' }));
    expect(replaceMock).toHaveBeenLastCalledWith('/activity?sender_q=acme&group=sender');
  });

  it('removing the window chip returns to the default window', async () => {
    currentSearch = 'window=90d';
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({})], meta: { ...META_BASE, window: '90d' } }),
      },
    ]);
    renderScreen();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Remove filter: Last 90 days' }),
    );
    expect(replaceMock).toHaveBeenLastCalledWith('/activity?window=30d');
  });
});

describe('ActivityScreen — weekly review (D246)', () => {
  const WEEK = { ...WEEKLY_ZERO, completed: 9, skipped: 2, failed: 1, recovered: 3, protected: 4 };

  it('shows one link per outcome and tracks factual counts once', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({ reviewOutcome: 'completed' })], meta: META_BASE }),
      },
      {
        method: 'GET',
        path: '/api/activity/weekly-review',
        respond: () => jsonOk({ data: WEEK }),
      },
    ]);
    renderScreen();

    const strip = await screen.findByRole('region', { name: /last 7 days/i });
    expect(within(strip).getAllByRole('link')).toHaveLength(5);
    const failed = within(strip).getByRole('link', { name: /^1 to review$/i });
    expect(strip.querySelector<HTMLElement>('[data-outcome-count="failed"]')?.style.color).toBe(
      'var(--dm-amber)',
    );
    expect(strip.querySelector<HTMLElement>('[data-outcome-count="completed"]')?.style.color).toBe(
      'var(--dm-fg)',
    );
    expect(failed).toHaveAttribute('href', expect.stringContaining('outcome=failed'));
    expect(failed).toHaveAttribute('href', expect.stringContaining('date_from='));
    await waitFor(() =>
      expect(trackMock).toHaveBeenCalledWith('weekly_review_viewed', {
        completed: 9,
        skipped: 2,
        failed: 1,
        recovered: 3,
        protected: 4,
      }),
    );
    expect(trackMock.mock.calls.filter(([name]) => name === 'weekly_review_viewed')).toHaveLength(
      1,
    );
  });

  it('keeps zero outcomes as muted tiles, and shows an empty week when the mailbox has activity', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({})], meta: META_BASE }),
      },
      {
        method: 'GET',
        path: '/api/activity/weekly-review',
        respond: () => jsonOk({ data: { ...WEEKLY_ZERO, completed: 2 } }),
      },
    ]);
    const view = renderScreen();
    const strip = await screen.findByRole('region', { name: /last 7 days/i });
    expect(within(strip).getAllByRole('link')).toHaveLength(5);
    expect(within(strip).getByRole('link', { name: /2 completed/i })).toBeInTheDocument();
    const failedZero = within(strip).getByRole('link', { name: /^0 to review$/i });
    expect(failedZero).toHaveAttribute('href', expect.stringContaining('outcome=failed'));
    expect(strip.querySelector<HTMLElement>('[data-outcome-count="failed"]')?.style.color).toBe(
      'var(--dm-fg-muted)',
    );
    view.unmount();

    // An all-zero week still shows while the mailbox has any activity.
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({})], meta: META_BASE }),
      },
    ]);
    const second = renderScreen();
    const empty = await screen.findByRole('region', { name: /last 7 days/i });
    expect(within(empty).getAllByRole('link')).toHaveLength(5);
    second.unmount();

    // A mailbox with no activity at all leaves it to the empty state.
    const zero = { ...STATS_BASE, archived: 0, unsubscribed: 0, kept: 0, later: 0 };
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({ data: [], meta: { ...META_BASE, stats: zero, allTimeStats: zero } }),
      },
    ]);
    renderScreen();
    await waitFor(() =>
      expect(trackMock.mock.calls.some(([name]) => name === 'weekly_review_viewed')).toBe(true),
    );
    expect(screen.queryByRole('region', { name: /last 7 days/i })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Activity summary' })).toBeNull();
  });

  /**
   * Founder decision 2026-08-19: on a sender-filtered page every number
   * narrows, including this strip. Before that its counts were
   * mailbox-wide and its links dropped `sender_q` on click, so a count
   * you saw for "one sender" opened the whole mailbox.
   */
  it('asks for, and links with, the active sender filter', async () => {
    currentSearch = 'sender_q=news%40brand.com';
    const weeklyUrls: string[] = [];
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [], meta: { ...META_BASE, senderQuery: 'news@brand.com' } }),
      },
      {
        method: 'GET',
        path: '/api/activity/weekly-review',
        respond: (_req: Request, url: URL) => {
          weeklyUrls.push(url.search);
          return jsonOk({ data: { ...WEEKLY_ZERO, completed: 1 } });
        },
      },
    ]);
    renderScreen();

    const strip = await screen.findByRole('region', { name: /for this sender/i });
    expect(weeklyUrls[0]).toContain('sender_q=news%40brand.com');
    const completed = within(strip).getByRole('link', { name: /1 completed/i });
    expect(completed).toHaveAttribute('href', expect.stringContaining('sender_q=news%40brand.com'));
    expect(completed).toHaveAttribute('href', expect.stringContaining('outcome=completed'));
  });

  it('the active outcome chip links back out of the outcome, dropping its own dates', async () => {
    currentSearch = `window=7d&outcome=protected&date_from=${encodeURIComponent(
      WEEKLY_ZERO.from,
    )}&date_to=${encodeURIComponent(WEEKLY_ZERO.to)}`;
    let requested = '';
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: (_req, url) => {
          requested = url.search;
          return jsonOk({
            data: [],
            meta: { ...META_BASE, window: '7d', outcomes: ['protected'] },
          });
        },
      },
      {
        method: 'GET',
        path: '/api/activity/weekly-review',
        respond: () => jsonOk({ data: WEEK }),
      },
    ]);
    renderScreen();
    await waitFor(() => expect(requested).toContain('outcome=protected'));
    const strip = await screen.findByRole('region', { name: /last 7 days/i });
    const active = within(strip).getByRole('link', { name: /4 skipped for protected/i });
    expect(active).toHaveAttribute('aria-current', 'page');
    expect(active).toHaveAttribute('href', '/activity?window=7d');
  });

  it('offers a retry when the week cannot load, without blocking the feed', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({})], meta: META_BASE }),
      },
      {
        method: 'GET',
        path: '/api/activity/weekly-review',
        respond: () => jsonServerError(),
      },
    ]);
    renderScreen();
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Activity summary' })).toBeInTheDocument();
  });

  it('tracks each mailbox review once when the active mailbox changes', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [], meta: META_BASE }),
      },
    ]);
    const view = renderScreen();
    await waitFor(() =>
      expect(trackMock.mock.calls.filter(([name]) => name === 'weekly_review_viewed')).toHaveLength(
        1,
      ),
    );

    authState.activeMailboxId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    view.rerender(
      <QueryWrapper client={view.client}>
        <ActivityScreen />
      </QueryWrapper>,
    );
    await waitFor(() =>
      expect(trackMock.mock.calls.filter(([name]) => name === 'weekly_review_viewed')).toHaveLength(
        2,
      ),
    );
  });
});

describe('ActivityScreen — populated', () => {
  it('opens a review dialog prefilled from the current Activity filters with privacy opt-ins off', async () => {
    currentSearch = 'window=90d&source=manual&verb=archive%2Cdelete&sender_q=private%40example.com';
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({})], meta: META_BASE }),
      },
    ]);
    renderScreen();

    await userEvent.click(await screen.findByText('Help with Activity'));
    await userEvent.click(screen.getByRole('button', { name: 'Export for support' }));
    const dialog = await screen.findByRole('dialog', { name: 'Download activity details' });
    expect(within(dialog).getByText('active+mailbox@example.com')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Manual' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(dialog).getByRole('button', { name: 'Archived' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(dialog).getByRole('button', { name: 'Moved to Gmail Trash' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(dialog).getByRole('button', { name: '90 days' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(dialog).getByRole('searchbox', { name: 'Search sender' })).toHaveValue(
      'private@example.com',
    );
    expect(
      within(dialog).getByRole('checkbox', { name: /include full sender addresses/i }),
    ).not.toBeChecked();
    expect(
      within(dialog).getByRole('checkbox', { name: /include technical details/i }),
    ).not.toBeChecked();
    const bundle = within(dialog).getByText(WS2_COPY.simplify.activity.bundleIncludes);
    const appendix = within(dialog).getByText('What technical details can be included?');
    expect(
      bundle.compareDocumentPosition(appendix) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('sends edited filters and independent privacy opt-ins, then shows a recoverable error', async () => {
    currentSearch = 'verb=archive&outcome=failed';
    let exportUrl: URL | null = null;
    let exportRequest: Request | null = null;
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({})], meta: META_BASE }),
      },
      {
        method: 'GET',
        path: '/api/activity/export',
        respond: (request, url) => {
          exportRequest = request;
          exportUrl = url;
          return jsonServerError('bundle_failed');
        },
      },
    ]);
    renderScreen();

    await userEvent.click(await screen.findByText('Help with Activity'));
    await userEvent.click(screen.getByRole('button', { name: 'Export for support' }));
    const dialog = await screen.findByRole('dialog', { name: 'Download activity details' });
    expect(within(dialog).getByText(/result: to review/i)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Autopilot' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Archived' }));
    const senderSearch = within(dialog).getByRole('searchbox', { name: 'Search sender' });
    await userEvent.clear(senderSearch);
    await userEvent.type(senderSearch, 'edited@example.com');
    await userEvent.click(
      within(dialog).getByRole('checkbox', { name: /include full sender addresses/i }),
    );
    await userEvent.click(
      within(dialog).getByRole('checkbox', { name: /include technical details/i }),
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Download details' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(/couldn[’']t prepare the download/i);
    expect(exportUrl).not.toBeNull();
    expect(exportUrl!.searchParams.get('source')).toBe('autopilot');
    expect(exportUrl!.searchParams.has('verb')).toBe(false);
    expect(exportUrl!.searchParams.get('sender_q')).toBe('edited@example.com');
    expect(exportUrl!.searchParams.get('outcome')).toBe('failed');
    expect(exportUrl!.searchParams.get('sender_addresses')).toBe('full');
    expect(exportUrl!.searchParams.get('include_technical')).toBe('true');
    expect(exportRequest!.headers.get('x-active-mailbox-id')).toBe(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    );
    expect(within(dialog).getByRole('button', { name: 'Download details' })).toBeEnabled();
  });

  it('registers the Undo disclosure as the screen help', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({})], meta: META_BASE }),
      },
    ]);
    renderScreen();
    await screen.findByText('Sender One');

    // Asserted against what the screen registers (not just the exported
    // constant) so a regression that stops wiring the disclosure into the
    // `<ScreenIntro>` is also caught here.
    const help = useUiStore.getState().screenHelp;
    expect(help?.id).toBe('activity');
    expect(help?.body).toBe(activityUndoRecoveryHelp);
  });

  it('discloses what Undo cannot take back, without hedging the window', () => {
    expect(activityUndoRecoveryHelp).toContain('Undo Archive, Later or Delete for 30 days');
    expect(activityUndoRecoveryHelp).toContain('Gmail Trash');
    expect(activityUndoRecoveryHelp).toContain('Unsubscribe requests can’t be recalled');
    expect(activityUndoRecoveryHelp).not.toMatch(/plan/i);
  });

  it('renders the D59 stats line with verb counts', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [row({})],
            meta: META_BASE,
          }),
      },
    ]);
    renderScreen();
    // One line, one count per verb. The unsubscribe bucket counts
    // requests, so the honest label is "Unsubscribes", never the
    // success-claiming "Unsubscribed" (D9).
    const summary = await screen.findByRole('region', { name: 'Activity summary' });
    expect(within(summary).getByText('Last 30 days')).toBeInTheDocument();
    expect(
      within(summary)
        .getAllByRole('button')
        .map(
          (el) =>
            `${el.firstChild?.textContent}${el.querySelector('[data-summary-count]')?.textContent}`,
        ),
    ).toEqual([
      'Archived12',
      'Moved to Gmail Trash0',
      'Unsubscribe requests4',
      'Moved to Later1',
      'Kept3',
    ]);
  });

  it('pairs impact totals with explicit periods and keeps action counts behind a disclosure', async () => {
    const stats = {
      ...STATS_BASE,
      archived: 60,
      deleted: 1,
      later: 2,
      emailCounts: { archived: 8420, deleted: 1, later: 96 },
      senderCounts: { archived: 48, deleted: 1, later: 2, unsubscribed: 2, kept: 1 },
    };
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [row({ affectedCount: 10 })],
            meta: {
              ...META_BASE,
              stats,
              allTimeStats: {
                ...stats,
                emailCounts: { archived: 41850, deleted: 234, later: 731 },
                senderCounts: { archived: 240, deleted: 3, later: 19, unsubscribed: 2, kept: 1 },
              },
            },
          }),
      },
    ]);
    renderScreen();
    const summary = await screen.findByRole('region', { name: 'Activity summary' });
    const archived = within(summary).getByRole('button', { name: /Archived/ });
    expect(within(archived).getByText('8,420')).toBeInTheDocument();
    expect(within(archived).getByText('emails')).toBeInTheDocument();
    expect(within(archived).getByText('from 48 senders')).toBeInTheDocument();
    expect(within(archived).getByText('from 240 senders')).toBeInTheDocument();
    expect(within(archived).queryByText('60 actions')).toBeNull();
    expect(within(summary).getByText('Last 30 days')).toBeInTheDocument();
    expect(within(summary).queryByText('In the last 30 days')).toBeNull();
    const details = summary.querySelector('details')!;
    expect(details).not.toHaveAttribute('open');
    expect(within(details).getByText('Archived: 60 actions')).not.toBeVisible();
    await userEvent.click(within(details).getByText('View action counts'));
    expect(details).toHaveAttribute('open');
    expect(within(details).getByText('Archived: 60 actions')).toBeVisible();
    expect(within(archived).getByText('All time: 41,850 emails')).toBeInTheDocument();
    const deleted = within(summary).getByRole('button', { name: /Moved to Gmail Trash/ });
    expect(within(deleted).getByText('email')).toBeInTheDocument();
    expect(within(deleted).getByText('from 1 sender')).toBeInTheDocument();
    expect(within(deleted).getByText('from 3 senders')).toBeInTheDocument();
    expect(within(deleted).queryByText('1 action')).toBeNull();
    expect(within(deleted).getByText('All time: 234 emails')).toBeInTheDocument();
    const later = within(summary).getByRole('button', { name: /Later/ });
    expect(within(later).getByText('96')).toBeInTheDocument();
    expect(within(later).getByText('emails')).toBeInTheDocument();
    expect(within(later).getByText('from 2 senders')).toBeInTheDocument();
    const unsubscribes = within(summary).getByRole('button', { name: /Unsubscribe requests/ });
    expect(within(unsubscribes).getByText('2')).toBeInTheDocument();
    expect(within(unsubscribes).getByText('senders')).toBeInTheDocument();
    expect(within(unsubscribes).queryByText('4 actions')).toBeNull();
    const kept = within(summary).getByRole('button', { name: /Kept/ });
    expect(within(kept).getByText('sender')).toBeInTheDocument();
    expect(within(kept).queryByText('3 actions')).toBeNull();
    await userEvent.click(deleted);
    expect(replaceMock).toHaveBeenLastCalledWith('/activity?verb=delete');
  });

  it('omits unknown sender totals when an older API supplies only email totals', async () => {
    const stats = {
      ...STATS_BASE,
      emailCounts: { archived: 8420, deleted: 234, later: 96 },
      senderCounts: { unsubscribed: 2, kept: 1 },
    };
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({ data: [row({})], meta: { ...META_BASE, stats, allTimeStats: stats } }),
      },
    ]);
    renderScreen();
    const summary = await screen.findByRole('region', { name: 'Activity summary' });
    const archived = within(summary).getByRole('button', { name: /Archived/ });
    expect(within(archived).getByText('8,420')).toBeInTheDocument();
    expect(within(archived).queryByText(/from .* senders?/)).toBeNull();
  });

  it('labels an older API count as actions when email totals are unavailable', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({ affectedCount: 1000 })], meta: META_BASE }),
      },
    ]);
    renderScreen();
    const summary = await screen.findByRole('region', { name: 'Activity summary' });
    const archived = within(summary).getByRole('button', { name: /Archived/ });
    expect(within(archived).getByText('12')).toBeInTheDocument();
    expect(within(archived).getByText('actions')).toBeInTheDocument();
    expect(within(archived).queryByText('emails archived')).toBeNull();
    expect(within(archived).queryByText('1,000')).toBeNull();
  });

  it('puts the all-time total under each window count, formatted', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [row({})],
            meta: { ...META_BASE, allTimeStats: { ...STATS_BASE, archived: 1335 } },
          }),
      },
    ]);
    renderScreen();
    const summary = await screen.findByRole('region', { name: 'Activity summary' });
    const archived = within(summary).getByRole('button', { name: /Archived/ });
    expect(within(archived).getByText('All time: 1,335 actions')).toBeInTheDocument();
    expect(within(archived).getByText('12')).toBeInTheDocument();
    // Still the verb filter.
    await userEvent.click(archived);
    expect(replaceMock).toHaveBeenLastCalledWith('/activity?verb=archive');
  });

  it('drops the all-time echo when the window already is all time', async () => {
    currentSearch = 'window=all';
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({})], meta: { ...META_BASE, window: 'all' } }),
      },
    ]);
    renderScreen();
    await screen.findByRole('region', { name: 'Activity summary' });
    expect(screen.queryByText(/^All time:/)).toBeNull();
  });

  it('keeps the five columns for an all-zero window, zeros muted, with the all-time totals', async () => {
    const zero = { ...STATS_BASE, archived: 0, unsubscribed: 0, kept: 0, later: 0 };
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({ undoState: { kind: 'executed', executedAt: new Date(NOW).toISOString() } }),
            ],
            meta: {
              ...META_BASE,
              stats: zero,
              allTimeStats: { ...zero, archived: 1335, deleted: 40 },
            },
          }),
      },
    ]);
    renderScreen();
    const summary = await screen.findByRole('region', { name: 'Activity summary' });
    expect(within(summary).getByText('Last 30 days')).toBeInTheDocument();
    expect(within(summary).queryByText(/Nothing in/)).toBeNull();
    expect(within(summary).getAllByRole('button')).toHaveLength(5);
    const archived = within(summary).getByRole('button', { name: /Archived/ });
    expect(within(archived).getByText('All time: 1,335 actions')).toBeInTheDocument();
    expect(summary.querySelector<HTMLElement>('[data-summary-count="archived"]')?.style.color).toBe(
      'var(--dm-fg-muted)',
    );
    // The window's rows are all undone — say why they aren't counted.
    expect(within(summary).getByText(/Undone actions aren’t counted/)).toBeInTheDocument();
  });

  it('only mentions undone actions when the window has one', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({})], meta: META_BASE }),
      },
    ]);
    renderScreen();
    const summary = await screen.findByRole('region', { name: 'Activity summary' });
    expect(within(summary).getByText(/Totals from every source/)).toBeInTheDocument();
    expect(within(summary).queryByText(/Undone actions/)).toBeNull();
  });

  it('a summary count toggles its verb filter', async () => {
    currentSearch = 'verb=delete';
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({})], meta: META_BASE }),
      },
    ]);
    renderScreen();
    const summary = await screen.findByRole('region', { name: 'Activity summary' });
    const deleted = within(summary).getByRole('button', { name: /Moved to Gmail Trash/ });
    expect(deleted).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(within(summary).getByRole('button', { name: /Archived/ }));
    expect(replaceMock).toHaveBeenLastCalledWith('/activity?verb=delete%2Carchive');
    await userEvent.click(deleted);
    expect(replaceMock).toHaveBeenLastCalledWith('/activity');
  });

  it('D55 defaults to window=30d when no ?window= present', async () => {
    let observedUrl = '';
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: (req, url) => {
          observedUrl = url.search;
          return jsonOk({
            data: [],
            meta: META_BASE,
          });
        },
      },
    ]);
    renderScreen();
    await waitFor(() => expect(observedUrl).toContain('window=30d'));
  });

  it('D56 source chip click drives router.replace with ?source=', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [],
            meta: META_BASE,
          }),
      },
    ]);
    renderScreen();
    const filters = await openFilters();
    await userEvent.click(within(filters).getByRole('button', { name: 'Triage' }));
    expect(replaceMock).toHaveBeenCalledWith(expect.stringContaining('source=triage'));
  });
});

describe('ActivityScreen — D58 undo affordances', () => {
  it('keeps row Undo busy until Gmail completion, scopes it to one action, then refreshes', async () => {
    let finish!: (response: Response) => void;
    let done = false;
    let scopedRequest = false;
    let observedMailbox: string | null = null;
    let polls = 0;
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({
                undoState: done
                  ? { kind: 'executed', executedAt: new Date(NOW).toISOString() }
                  : { kind: 'available', token: 'undo-one', expiresAt: '2099-01-01T00:00:00Z' },
              }),
            ],
            meta: META_BASE,
          }),
      },
      {
        method: 'POST',
        path: '/api/undo/undo-one/action',
        respond: (req) => {
          scopedRequest = true;
          observedMailbox = req.headers.get('X-Active-Mailbox-Id');
          return jsonOk({ data: { actionId: 'reverse-one', reverted: false } });
        },
      },
      {
        method: 'GET',
        path: '/api/actions/reverse-one',
        respond: () => {
          polls++;
          return new Promise<Response>((resolve) => {
            finish = resolve;
          });
        },
      },
    ]);
    renderScreen();
    await userEvent.click(await screen.findByRole('button', { name: /^undo/i }));
    await waitFor(() => expect(polls).toBe(1));
    expect(screen.getByRole('button', { name: /undoing/i })).toBeDisabled();
    expect(screen.queryByText(/^Undone$/)).not.toBeInTheDocument();
    expect(scopedRequest).toBe(true);
    expect(observedMailbox).toBe(authState.activeMailboxId);
    done = true;
    await act(async () =>
      finish(
        jsonOk({
          data: {
            actionId: 'reverse-one',
            status: 'done',
            direction: 'reverse',
            affectedCount: 1,
            requestedCount: 1,
            undoRevertedAt: new Date(NOW).toISOString(),
          },
        }),
      ),
    );
    expect(await screen.findByText(/^Undone$/)).toBeInTheDocument();
  });

  // The transport line carries the undo token and names no next step.
  it('says an Undo it cannot confirm may be tried again, never the raw request', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({
                undoState: {
                  kind: 'available',
                  token: 'undo-one',
                  expiresAt: '2099-01-01T00:00:00Z',
                },
              }),
            ],
            meta: META_BASE,
          }),
      },
      { method: 'POST', path: '/api/undo/undo-one/action', respond: () => jsonServerError('boom') },
    ]);
    renderScreen();
    await userEvent.click(await screen.findByRole('button', { name: /^undo/i }));
    expect(await screen.findByText('Can’t tell if undo started — try again.')).toBeInTheDocument();
    expect(screen.queryByText(/undo-one|\/api\//)).toBeNull();
  });

  // The same fact reads the same on the pill and on Activity.
  it('says an expired Undo window in the pill’s words', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({
                undoState: {
                  kind: 'available',
                  token: 'undo-one',
                  expiresAt: '2099-01-01T00:00:00Z',
                },
              }),
            ],
            meta: META_BASE,
          }),
      },
      {
        method: 'POST',
        path: '/api/undo/undo-one/action',
        respond: () =>
          new Response(
            JSON.stringify({ error: { code: 'GONE', message: 'Undo window has expired.' } }),
            {
              status: 410,
              headers: { 'content-type': 'application/json' },
            },
          ),
      },
    ]);
    renderScreen();
    await userEvent.click(await screen.findByRole('button', { name: /^undo/i }));
    expect(await screen.findByText('Undo window has expired')).toBeInTheDocument();
  });

  it('renders "Undo →" button for `available`', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({
                undoState: {
                  kind: 'available',
                  token: '11111111-1111-1111-1111-111111111111',
                  expiresAt: new Date(NOW + 24 * 60 * 60 * 1000).toISOString(),
                },
              }),
            ],
            meta: META_BASE,
          }),
      },
    ]);
    renderScreen();
    // The redesigned UndoCell renders "Undo" + a `↺` arrow span; the
    // accessible name is "Undo ↺" — match the verb only.
    await waitFor(() => expect(screen.getByRole('button', { name: /^undo/i })).toBeInTheDocument());
  });

  it('renders UNDONE pill for `executed`', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({
                undoState: { kind: 'executed', executedAt: new Date(NOW).toISOString() },
              }),
            ],
            meta: META_BASE,
          }),
      },
    ]);
    renderScreen();
    await waitFor(() => expect(screen.getByText(/^Undone$/)).toBeInTheDocument());
    // A quiet status, not an Undo control.
    expect(screen.getByText(/^Undone$/).closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: /^undo/i })).toBeNull();
  });

  it('marks each row with a rail in its verb’s colour', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({ id: 'a-1', action: 'delete' }),
              row({ id: 'a-2', action: 'marked_protected', affectedCount: 0 }),
            ],
            meta: META_BASE,
          }),
      },
    ]);
    const { container } = renderScreen();
    await waitFor(() => expect(container.querySelectorAll('[data-action-rail]')).toHaveLength(2));
    const rail = (action: string) =>
      container.querySelector<HTMLElement>(`[data-action-rail="${action}"]`);
    expect(rail('delete')?.style.background).toBe('var(--dm-danger-text)');
    expect(rail('marked_protected')?.style.background).toBe('var(--dm-primary)');
  });

  it('D56 — renders a distinct endpoint-accepted row for the outcome action', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [row({ id: 'a-confirmed', action: 'unsubscribe_confirmed', affectedCount: 0 })],
            meta: META_BASE,
          }),
      },
    ]);
    renderScreen();
    // The outcome row renders its own label, distinct from the intent's
    // "Unsubscribe requested" — and the confirmed row shows no count (0 affected).
    await waitFor(() =>
      expect(screen.getByText(/^Unsubscribe request accepted$/)).toBeInTheDocument(),
    );
    // Anchored to the row's count. A bare /email/ also matched the stats
    // footnote ("Counts actions, not emails.") and failed for the wrong reason.
    expect(screen.queryByText(/^\d+ emails?$/)).not.toBeInTheDocument();
  });

  it('D9 — the intent row records the request, never success', async () => {
    // A one-click POST can still fail and a mailto is manual (D230), so the
    // intent row must not claim completion — otherwise a FAILED unsubscribe
    // reads as done. The intent renders "Unsubscribe requested"; only the
    // separate `unsubscribe_confirmed` row records endpoint acceptance. (The stats
    // tile + verb chip legitimately keep the aggregate "Unsubscribed"
    // label, so we assert the ROW label positively rather than the absence
    // of "Unsubscribed" anywhere on the page.)
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [row({ id: 'a-intent', action: 'unsubscribe', affectedCount: 0 })],
            meta: META_BASE,
          }),
      },
    ]);
    renderScreen();
    await waitFor(() => expect(screen.getByText(/^Unsubscribe requested$/)).toBeInTheDocument());
  });

  it('shows one combined unsubscribe-and-move row and keeps Undo', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({
                id: 'move-1',
                action: 'archive',
                affectedCount: 1,
                combinedUnsubscribe: true,
                undoState: {
                  kind: 'available',
                  token: 'undo-combined',
                  expiresAt: '2099-01-01T00:00:00.000Z',
                },
              }),
            ],
            meta: META_BASE,
          }),
      },
    ]);
    renderScreen();
    expect(await screen.findByText('Unsubscribe requested · Archived 1 email')).toBeInTheDocument();
    expect(screen.queryByText('Unsubscribe request recorded')).toBeNull();
    expect(screen.getByRole('button', { name: /^undo/i })).toBeEnabled();
  });

  it('uses the plural and delete forms of the combined row', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({
                id: 'move-n',
                action: 'archive',
                affectedCount: 4,
                combinedUnsubscribe: true,
              }),
              row({
                id: 'move-d',
                action: 'delete',
                affectedCount: 1,
                combinedUnsubscribe: true,
              }),
            ],
            meta: META_BASE,
          }),
      },
    ]);
    renderScreen();
    expect(
      await screen.findByText('Unsubscribe requested · Archived 4 emails'),
    ).toBeInTheDocument();
    expect(screen.getByText('Unsubscribe requested · Deleted 1 email')).toBeInTheDocument();
  });

  it('renders UNDO EXPIRED for `expired`', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({
                undoState: { kind: 'expired', expiredAt: new Date(NOW).toISOString() },
              }),
            ],
            meta: META_BASE,
          }),
      },
    ]);
    renderScreen();
    await waitFor(() => expect(screen.getByText(/^Expired$/i)).toBeInTheDocument());
  });

  it('renders nothing for `unavailable`', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [row({ undoState: { kind: 'unavailable' } })],
            meta: META_BASE,
          }),
      },
    ]);
    renderScreen();
    await waitFor(() => expect(screen.getByText(/Sender One/)).toBeInTheDocument());
    // No undo-cell content for `unavailable` — no button, no pill.
    expect(screen.queryByRole('button', { name: /^undo/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/^Undone$/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Expired$/i)).not.toBeInTheDocument();
  });
});

describe('ActivityScreen — pure helpers', () => {
  it('activityActionDot takes the verb registry tone, and outlines protection', () => {
    expect(activityActionDot('delete')).toEqual({ color: 'var(--dm-danger-text)', outline: false });
    expect(activityActionDot('archive')).toEqual({ color: 'var(--dm-fg)', outline: false });
    expect(activityActionDot('unsubscribe_failed').color).toBe('var(--dm-amber)');
    expect(activityActionDot('later').color).toBe('var(--dm-primary)');
    expect(activityActionDot('keep').color).toBe('var(--dm-fg-muted)');
    expect(activityActionDot('unmarked_protected')).toEqual({
      color: 'var(--dm-primary)',
      outline: true,
    });
  });

  it('activityDayLabel says Today / Yesterday in the user zone, then the date', () => {
    const tz = 'Asia/Kolkata';
    // 20:00 UTC on Aug 10 is already Aug 11 in IST — the user zone
    // decides which day a row falls under, not the machine.
    const now = new Date('2026-08-11T06:00:00Z').getTime();
    expect(activityDayLabel('2026-08-10T20:00:00Z', now, tz)).toBe('Today');
    expect(activityDayLabel('2026-08-10T12:00:00Z', now, tz)).toBe('Yesterday');
    expect(activityDayLabel('2026-08-10T20:00:00Z', now, 'UTC')).toBe('Yesterday');
    expect(activityDayLabel('2026-08-03T12:00:00Z', now, tz)).toBe('Mon, Aug 3');
    // Another year says so; an unparseable stamp never reads as a day.
    expect(activityDayLabel('2025-12-31T12:00:00Z', now, 'UTC')).toBe('Wed, Dec 31, 2025');
    expect(activityDayLabel('not-a-date', now, tz)).toBe('Unknown date');
  });

  it('activityDayLabel is absolute before the clock is known (server render)', () => {
    expect(activityDayLabel('2026-08-10T12:00:00Z', null, 'UTC')).toBe('Mon, Aug 10');
  });

  it('activityRowTime is a clock under a day header and dated inside a sender group', () => {
    expect(activityRowTime('2026-08-12T10:34:56Z', 'Asia/Kolkata', false)).toBe('4:04 PM');
    expect(activityRowTime('2026-08-12T10:34:56Z', 'UTC', true)).toBe('Aug 12, 10:34 AM');
    expect(activityRowTime('not-a-date', 'UTC', false)).toBe('');
  });

  it('absoluteTime keeps seconds — the bucket alone hides one composite burst', () => {
    // Three rows of one composite all render the same minute; only the
    // exact stamp shows they were seconds apart (founder, 2026-08-12).
    // Exact strings via an explicit zone: locale is pinned to en-US, so
    // only the zone may move the label — never the machine.
    expect(absoluteTime('2026-08-12T10:34:56Z', 'Asia/Kolkata')).toBe('Aug 12, 2026, 4:04:56 PM');
    expect(absoluteTime('2026-08-12T10:34:56Z', 'UTC')).toBe('Aug 12, 2026, 10:34:56 AM');
  });

  it('absoluteTime returns empty for an unparseable stamp', () => {
    expect(absoluteTime('not-a-date')).toBe('');
  });

  it('windowToLabel renders the picked calendar day, whatever the machine zone', () => {
    // `readIsoDate` normalizes a date-input pick to a UTC-midnight
    // instant; the label must recover that exact day (an unpinned
    // formatter shows the PREVIOUS day in UTC-negative zones and
    // mismatches hydration in every non-en-US locale).
    expect(windowToLabel('30d', '2026-08-01T00:00:00.000Z', '2026-08-10T00:00:00.000Z')).toBe(
      'Aug 1 – Aug 10',
    );
    expect(windowToLabel('30d', null, '2026-08-10T00:00:00.000Z')).toBe('… – Aug 10');
    expect(windowToLabel('7d', null, null)).toBe('Last 7 days');
  });

  it('formatExpiry pins the undo-expiry day to the user zone', () => {
    // 20:00 UTC is already the NEXT day in IST — the user zone decides
    // the day, not the server or browser zone.
    expect(formatExpiry('2026-08-10T20:00:00Z', 'Asia/Kolkata')).toBe('Aug 11');
    expect(formatExpiry('2026-08-10T20:00:00Z', 'UTC')).toBe('Aug 10');
  });

  it('keeps ASCII Sep and a normal space when Intl would say Sept or insert a narrow space', () => {
    const date = vi.spyOn(Date.prototype, 'toLocaleDateString').mockReturnValue('Tue, Sept 15');
    const time = vi
      .spyOn(Date.prototype, 'toLocaleString')
      .mockReturnValue('Sep 15, 12:00\u202fPM');
    try {
      expect(activityDayLabel('2026-09-15T12:00:00Z', null, 'UTC')).toBe('Tue, Sep 15');
      expect(activityRowTime('2026-09-15T12:00:00Z', 'UTC', true)).toBe('Sep 15, 12:00 PM');
      expect(activityRowTime('2026-09-15T12:00:00Z', 'UTC', false)).toBe('12:00 PM');
      expect(formatExpiry('2026-09-15T12:00:00Z', 'UTC')).toBe('Sep 15');
      expect(windowToLabel('30d', '2026-09-01T00:00:00.000Z', '2026-09-15T00:00:00.000Z')).toBe(
        'Sep 1 – Sep 15',
      );
      expect(activityRowTime('2026-09-15T12:00:00Z', 'UTC', true)).not.toMatch(/\u202f|Sept/);
    } finally {
      date.mockRestore();
      time.mockRestore();
    }
  });
});

// ── B-track Activity power-options ───────────────────────────────────

describe('ActivityScreen — outcome-aware recovery', () => {
  it('uses progress and failed labels instead of completed-outcome copy', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({
                id: 'queued-archive',
                action: 'archive',
                executionState: {
                  kind: 'in_progress',
                  actionId: '11111111-1111-1111-1111-111111111111',
                  requestedCount: 2,
                  isRecovery: false,
                  status: 'queued',
                },
              }),
              row({
                id: 'failed-delete',
                action: 'delete',
                executionState: {
                  kind: 'failed',
                  actionId: '22222222-2222-2222-2222-222222222222',
                  rootActionId: '22222222-2222-2222-2222-222222222222',
                  requestedCount: 1,
                  errorCode: null,
                  resolution: 'support',
                },
              }),
            ],
            meta: META_BASE,
          }),
      },
    ]);
    renderScreen();

    expect(await screen.findByText('Archiving…')).toBeInTheDocument();
    expect(screen.getByText('Delete failed')).toBeInTheDocument();
    expect(screen.getByText('Running…')).toBeInTheDocument();
  });

  it('verifies provider state before enqueueing one idempotent recovery attempt', async () => {
    let recoveryPosts = 0;
    const idempotencyKeys: string[] = [];
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({
                action: 'archive',
                affectedCount: 3,
                executionState: {
                  kind: 'failed',
                  actionId: '11111111-1111-1111-1111-111111111111',
                  rootActionId: '11111111-1111-1111-1111-111111111111',
                  requestedCount: 3,
                  errorCode: 'GMAIL_RATE_LIMITED',
                  resolution: 'review',
                },
              }),
            ],
            meta: META_BASE,
          }),
      },
      {
        method: 'POST',
        path: '/api/actions/11111111-1111-1111-1111-111111111111/recovery-preview',
        respond: () =>
          jsonOk({
            data: recoveryPreview({ status: 'verifying', outcome: null }),
          }),
      },
      {
        method: 'GET',
        path: '/api/actions/recovery-previews/22222222-2222-2222-2222-222222222222',
        respond: () =>
          jsonOk({
            data: recoveryPreview({
              status: 'ready',
              outcome: 'partial',
              remainingCount: 2,
              alreadyAppliedCount: 1,
            }),
          }),
      },
      {
        method: 'POST',
        path: '/api/actions/recovery-previews/22222222-2222-2222-2222-222222222222/retry',
        respond: async (req) => {
          recoveryPosts += 1;
          idempotencyKeys.push(req.headers.get('Idempotency-Key') ?? '');
          await new Promise((resolve) => setTimeout(resolve, 20));
          if (recoveryPosts === 1) return jsonServerError('queue_unavailable');
          return jsonOk({
            data: {
              previewId: '22222222-2222-2222-2222-222222222222',
              rootActionId: '11111111-1111-1111-1111-111111111111',
              actionId: '33333333-3333-3333-3333-333333333333',
              attempt: 1,
              status: 'queued',
              replayed: false,
            },
          });
        },
      },
    ]);
    renderScreen();

    await userEvent.click(await screen.findByRole('button', { name: /check and retry/i }));
    const dialog = await screen.findByRole(
      'dialog',
      { name: /review this failed archive/i },
      { timeout: 5000 },
    );
    const account = within(dialog).getByRole('note', {
      name: 'Gmail account: active+mailbox@example.com',
    });
    expect(account.closest('details')).toBeNull();
    expect(account).toBeVisible();
    expect(within(dialog).getByText(/nothing changes until you confirm/i)).toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByText('2')).toBeInTheDocument());
    expect(within(dialog).getByText('1')).toBeInTheDocument();
    expect(within(dialog).queryByText(/is Protected/)).not.toBeInTheDocument();

    const confirm = within(dialog).getByRole('button', { name: 'Finish it' });
    await userEvent.dblClick(confirm);
    await waitFor(() => expect(recoveryPosts).toBe(1));
    expect(idempotencyKeys[0]!.length).toBeGreaterThanOrEqual(8);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      /can’t tell if the retry started.*won’t run twice/i,
    );
    await userEvent.click(confirm);
    await waitFor(() => expect(recoveryPosts).toBe(2));
    expect(idempotencyKeys[1]).toBe(idempotencyKeys[0]);
    await waitFor(() =>
      expect(screen.queryByTestId('action-recovery-dialog')).not.toBeInTheDocument(),
    );
  });

  // D245 (founder decision c): bulk skips Protected senders, but a retry
  // is one reviewed decision — the review says so, and its button is the
  // consent the server checks for.
  describe('a Protected sender in the review', () => {
    const failedDelete = row({
      action: 'delete',
      executionState: {
        kind: 'failed',
        actionId: '11111111-1111-1111-1111-111111111111',
        rootActionId: '11111111-1111-1111-1111-111111111111',
        requestedCount: 2,
        errorCode: 'GMAIL_RATE_LIMITED',
        resolution: 'review',
      },
    });

    function stub(
      ready: ActionRecoveryPreviewResult,
      {
        retry = () =>
          jsonOk({
            data: {
              previewId: ready.previewId,
              rootActionId: ready.rootActionId,
              actionId: '33333333-3333-3333-3333-333333333333',
              attempt: 1,
              status: 'queued',
              replayed: false,
            },
          }),
        listed = failedDelete,
      }: { retry?: (body: unknown) => Response; listed?: ActivityRowWire } = {},
    ) {
      const bodies: unknown[] = [];
      installFetchStub([
        {
          method: 'GET',
          path: '/api/activity',
          respond: () => jsonOk({ data: [listed], meta: META_BASE }),
        },
        {
          method: 'POST',
          path: '/api/actions/11111111-1111-1111-1111-111111111111/recovery-preview',
          respond: () => jsonOk({ data: ready }),
        },
        {
          method: 'GET',
          path: '/api/actions/recovery-previews/22222222-2222-2222-2222-222222222222',
          respond: () => jsonOk({ data: ready }),
        },
        {
          method: 'POST',
          path: '/api/actions/recovery-previews/22222222-2222-2222-2222-222222222222/retry',
          respond: async (req) => {
            const body = await req.json();
            bodies.push(body);
            return retry(body);
          },
        },
      ]);
      return bodies;
    }

    const protectedNow = () =>
      new Response(
        JSON.stringify({
          error: { code: 'RECOVERY_SENDER_PROTECTED', message: 'Protected now.' },
        }),
        { status: 409, headers: { 'content-type': 'application/json' } },
      );

    async function openReview() {
      renderScreen();
      await userEvent.click(await screen.findByRole('button', { name: /check and retry/i }));
      return screen.findByRole('dialog', { name: /review this failed delete/i }, { timeout: 5000 });
    }

    it('names the sender and why, and "Delete anyway" carries the consent', async () => {
      const bodies = stub(
        recoveryPreview({ verb: 'delete', senderProtected: true, protectionReason: 'starred' }),
      );
      const dialog = await openReview();
      expect(
        await within(dialog).findByText('Sender One is Protected because you starred a message.'),
      ).toBeInTheDocument();
      await userEvent.click(within(dialog).getByRole('button', { name: 'Delete anyway' }));
      await waitFor(() => expect(bodies).toEqual([{ senderProtected: true }]));
    });

    // §2.3: where the email goes and how to undo it, once each; the count
    // grid already says what Gmail does not reflect yet. Delete's button
    // reads as the destructive action it is, as on every sibling surface.
    it('says where a Delete goes and how to undo it, on a danger button', async () => {
      stub(recoveryPreview({ verb: 'delete' }));
      const dialog = await openReview();
      expect(
        await within(dialog).findByText('They move to Gmail Trash. You can undo it from Activity.'),
      ).toBeInTheDocument();
      expect(within(dialog).queryByText(/does not yet reflect/)).toBeNull();
      expect(within(dialog).getByRole('button', { name: 'Delete 3' }).style.background).toBe(
        tokens.color.danger,
      );
    });

    // Confirm re-applies the whole verified set: mail moved back since the
    // check moves again. The button and the line say so (adversarial review
    // 2026-09-27), and a Delete reads as the Delete it is.
    it('names the confirm for what it does when Gmail already reflects the action', async () => {
      stub(
        recoveryPreview({
          verb: 'delete',
          outcome: 'already_applied',
          remainingCount: 0,
          alreadyAppliedCount: 3,
        }),
      );
      const dialog = await openReview();
      expect(await within(dialog).findByText(/Confirming does it again/)).toBeInTheDocument();
      const again = within(dialog).getByRole('button', { name: 'Delete again' });
      expect(again).toBeEnabled();
      expect(again.style.background).toBe(tokens.color.danger);
    });

    it('still says so when no reason comes with the review', async () => {
      stub(recoveryPreview({ verb: 'delete', senderProtected: true }));
      const dialog = await openReview();
      expect(await within(dialog).findByText('Sender One is Protected.')).toBeInTheDocument();
    });

    // The retry re-applies its whole set, so mail moved back since the check
    // would change: the consent it sends is one the reader has seen.
    it('asks for the consent it sends when Gmail already reflects the action', async () => {
      const bodies = stub(
        recoveryPreview({
          verb: 'delete',
          senderProtected: true,
          protectionReason: 'replied',
          outcome: 'already_applied',
          remainingCount: 0,
          alreadyAppliedCount: 3,
        }),
      );
      const dialog = await openReview();
      expect(
        await within(dialog).findByText(
          'Sender One is Protected because you wrote to them at least 3 times.',
        ),
      ).toBeInTheDocument();
      expect(within(dialog).queryByRole('button', { name: 'Delete again' })).toBeNull();
      await userEvent.click(within(dialog).getByRole('button', { name: 'Delete anyway' }));
      await waitFor(() => expect(bodies).toEqual([{ senderProtected: true }]));
    });

    it('sends the review back to Gmail when the sender turned Protected after it was shown', async () => {
      const bodies = stub(recoveryPreview({ verb: 'delete', senderProtected: false }), {
        retry: protectedNow,
      });
      const dialog = await openReview();
      await userEvent.click(await within(dialog).findByRole('button', { name: 'Delete 3' }));
      await waitFor(() => expect(bodies).toEqual([{}]));
      expect(await within(dialog).findByRole('alert')).toHaveTextContent(
        'Sender One is Protected now — check Gmail again to confirm anyway.',
      );
      expect(within(dialog).getByRole('button', { name: 'Check Gmail again' })).toBeEnabled();
      expect(within(dialog).getByRole('button', { name: 'Delete 3' })).toBeDisabled();
    });

    // A refusal the dialog has no words of its own for: the review cannot
    // run, so "try again" would only be refused again (usability-editor).
    it('sends an unexplained refusal back to Gmail, not to a retry', async () => {
      stub(recoveryPreview({ verb: 'delete', senderProtected: false }), {
        retry: () =>
          new Response(
            JSON.stringify({ error: { code: 'RECOVERY_NOT_READY', message: 'not ready' } }),
            { status: 409, headers: { 'content-type': 'application/json' } },
          ),
      });
      const dialog = await openReview();
      await userEvent.click(await within(dialog).findByRole('button', { name: 'Delete 3' }));
      expect(await within(dialog).findByRole('alert')).toHaveTextContent(
        'Couldn’t start the retry — nothing changed. Check Gmail again.',
      );
      expect(within(dialog).getByRole('button', { name: 'Check Gmail again' })).toBeEnabled();
    });

    // A refusal that settles it: this review has nothing left to do, so a
    // second confirm would only be refused again (flow gate 2026-09-27).
    it('stops at a review already used, and re-reads Activity', async () => {
      const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
      try {
        stub(recoveryPreview({ verb: 'delete', senderProtected: false }), {
          retry: () =>
            new Response(
              JSON.stringify({ error: { code: 'RECOVERY_ALREADY_REQUESTED', message: 'used' } }),
              { status: 409, headers: { 'content-type': 'application/json' } },
            ),
        });
        const dialog = await openReview();
        const confirm = await within(dialog).findByRole('button', { name: 'Delete 3' });
        await userEvent.click(confirm);
        const alert = await within(dialog).findByRole('alert');
        expect(alert).toHaveTextContent('already used');
        expect(alert).not.toHaveTextContent('Refresh Activity');
        expect(confirm).toBeDisabled();
        expect(invalidate).toHaveBeenCalledWith({ queryKey: activityKeys.all });
      } finally {
        invalidate.mockRestore();
      }
    });

    // A legacy message-list action has no single sender to name.
    describe('with no single sender', () => {
      const listed = { ...failedDelete, sender: null };

      it('says a Protected sender is included', async () => {
        stub(recoveryPreview({ verb: 'delete', senderProtected: true }), { listed });
        const dialog = await openReview();
        expect(await within(dialog).findByText('A sender here is Protected.')).toBeInTheDocument();
      });

      it('does not call it "this sender" when refused', async () => {
        stub(recoveryPreview({ verb: 'delete', senderProtected: false }), {
          retry: protectedNow,
          listed,
        });
        const dialog = await openReview();
        await userEvent.click(await within(dialog).findByRole('button', { name: 'Delete 3' }));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent(
          'A sender here is Protected now — check Gmail again to confirm anyway.',
        );
      });
    });
  });

  it.each([
    ['ACTION_ALREADY_RECOVERED', 409, /already succeeded on retry/i],
    ['RECOVERY_ATTEMPT_STALE', 409, /newer attempt/i],
    ['ACTION_NOT_RECOVERABLE', 409, /no longer needs a retry/i],
  ] as const)(
    'a %s start refusal names the refusal, not a Gmail check that never ran',
    async (code, status, says) => {
      // These are raised before any Gmail read and repeat on every attempt:
      // "We couldn't check Gmail's current state" + "Check again" sent the
      // user into the same refusal.
      let activityReads = 0;
      installFetchStub([
        {
          method: 'GET',
          path: '/api/activity',
          respond: () => {
            activityReads += 1;
            return jsonOk({
              data: [
                row({
                  action: 'archive',
                  affectedCount: 3,
                  executionState: {
                    kind: 'failed',
                    actionId: '11111111-1111-1111-1111-111111111111',
                    rootActionId: '11111111-1111-1111-1111-111111111111',
                    requestedCount: 3,
                    errorCode: 'TransientError',
                    resolution: 'review',
                  },
                }),
              ],
              meta: META_BASE,
            });
          },
        },
        {
          method: 'POST',
          path: '/api/actions/11111111-1111-1111-1111-111111111111/recovery-preview',
          respond: () =>
            new Response(JSON.stringify({ error: { code, message: 'refused' } }), {
              status,
              headers: { 'content-type': 'application/json' },
            }),
        },
      ]);
      renderScreen();

      await userEvent.click(await screen.findByRole('button', { name: /check and retry/i }));
      const dialog = await screen.findByRole('dialog', { name: /review this failed archive/i });
      const alert = await within(dialog).findByRole('alert');
      expect(alert).toHaveTextContent(says);
      expect(alert).not.toHaveTextContent(/couldn.t check gmail/i);
      // No "Refresh Activity" control exists — Activity re-reads itself so
      // Close shows the row as it is now.
      expect(alert).not.toHaveTextContent(/refresh activity/i);
      expect(within(dialog).queryByRole('button', { name: 'Check again' })).toBeNull();
      const readsAtRefusal = activityReads;
      await waitFor(() => expect(activityReads).toBeGreaterThan(1));
      expect(readsAtRefusal).toBeGreaterThanOrEqual(1);
    },
  );

  it('requires a future return time when the failed Later schedule has passed', async () => {
    let confirmedWakeAt: string | undefined;
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({
                action: 'later',
                executionState: {
                  kind: 'failed',
                  actionId: '11111111-1111-1111-1111-111111111111',
                  rootActionId: '11111111-1111-1111-1111-111111111111',
                  requestedCount: 1,
                  errorCode: 'GMAIL_PROVIDER_ERROR',
                  resolution: 'review',
                },
              }),
            ],
            meta: META_BASE,
          }),
      },
      {
        method: 'POST',
        path: '/api/actions/11111111-1111-1111-1111-111111111111/recovery-preview',
        respond: () =>
          jsonOk({
            data: recoveryPreview({
              verb: 'later',
              status: 'ready',
              outcome: 'not_applied',
              requiresNewWakeAt: true,
            }),
          }),
      },
      {
        method: 'GET',
        path: '/api/actions/recovery-previews/22222222-2222-2222-2222-222222222222',
        respond: () =>
          jsonOk({
            data: recoveryPreview({
              verb: 'later',
              status: 'ready',
              outcome: 'not_applied',
              requiresNewWakeAt: true,
            }),
          }),
      },
      {
        method: 'POST',
        path: '/api/actions/recovery-previews/22222222-2222-2222-2222-222222222222/retry',
        respond: async (req) => {
          confirmedWakeAt = ((await req.json()) as { wakeAt?: string }).wakeAt;
          return jsonOk({
            data: {
              previewId: '22222222-2222-2222-2222-222222222222',
              rootActionId: '11111111-1111-1111-1111-111111111111',
              actionId: '33333333-3333-3333-3333-333333333333',
              attempt: 1,
              status: 'queued',
              replayed: false,
            },
          });
        },
      },
    ]);
    renderScreen();

    await userEvent.click(await screen.findByRole('button', { name: /check and retry/i }));
    const dialog = await screen.findByRole(
      'dialog',
      { name: /review this failed later/i },
      { timeout: 5000 },
    );
    const wakeInput = within(dialog).getByLabelText(/new return time/i);
    expect((wakeInput as HTMLInputElement).value.length).toBeGreaterThan(0);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Later 3' }));
    await waitFor(() => expect(confirmedWakeAt).toBeDefined());
    expect(new Date(confirmedWakeAt!).getTime()).toBeGreaterThan(Date.now());
  });

  it('rechecks Gmail and requests a new return time when a ready Later preview expires', async () => {
    let previewStarts = 0;
    const previewResult = () =>
      recoveryPreview({
        verb: 'later',
        status: 'ready',
        outcome: 'not_applied',
        requiresNewWakeAt: previewStarts > 1,
        wakeAt: previewStarts > 1 ? null : new Date(Date.now() + 60_000).toISOString(),
      });
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({
                action: 'later',
                executionState: {
                  kind: 'failed',
                  actionId: '11111111-1111-1111-1111-111111111111',
                  rootActionId: '11111111-1111-1111-1111-111111111111',
                  requestedCount: 1,
                  errorCode: 'GMAIL_PROVIDER_ERROR',
                  resolution: 'review',
                },
              }),
            ],
            meta: META_BASE,
          }),
      },
      {
        method: 'POST',
        path: '/api/actions/11111111-1111-1111-1111-111111111111/recovery-preview',
        respond: () => {
          previewStarts += 1;
          return jsonOk({ data: previewResult() });
        },
      },
      {
        method: 'GET',
        path: '/api/actions/recovery-previews/22222222-2222-2222-2222-222222222222',
        respond: () => jsonOk({ data: previewResult() }),
      },
      {
        method: 'POST',
        path: '/api/actions/recovery-previews/22222222-2222-2222-2222-222222222222/retry',
        // The real wire shape: `ConflictException({ code, message })`
        // leaves the filter as a 409 `{ error: { code, … } }` envelope.
        // This stub used to send a FLAT `{ code }` at 400 — a shape the
        // API never produces — which is the only reason the assertions
        // below passed while the screen's envelope reader was broken.
        respond: () =>
          new Response(
            JSON.stringify({
              error: {
                code: 'LATER_WAKE_TIME_REQUIRED',
                message: 'Choose a new future return time before recovering this Later action.',
              },
            }),
            { status: 409, headers: { 'content-type': 'application/json' } },
          ),
      },
    ]);
    renderScreen();

    await userEvent.click(await screen.findByRole('button', { name: /check and retry/i }));
    const dialog = await screen.findByRole(
      'dialog',
      { name: /review this failed later/i },
      { timeout: 5000 },
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Later 3' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      /saved return time has passed.*choose a new return time/i,
    );
    expect(within(dialog).getByRole('button', { name: 'Later 3' })).toBeDisabled();

    await userEvent.click(within(dialog).getByRole('button', { name: /check Gmail again/i }));
    await waitFor(() => expect(previewStarts).toBe(2));
    expect(await within(dialog).findByLabelText(/new return time/i)).toBeInTheDocument();
  });

  it('names an expired review and routes back to Gmail instead of a dead retry', async () => {
    let previewStarts = 0;
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({
                action: 'archive',
                executionState: {
                  kind: 'failed',
                  actionId: '11111111-1111-1111-1111-111111111111',
                  rootActionId: '11111111-1111-1111-1111-111111111111',
                  requestedCount: 1,
                  errorCode: 'GMAIL_PROVIDER_ERROR',
                  resolution: 'review',
                },
              }),
            ],
            meta: META_BASE,
          }),
      },
      {
        method: 'POST',
        path: '/api/actions/11111111-1111-1111-1111-111111111111/recovery-preview',
        respond: () => {
          previewStarts += 1;
          return jsonOk({ data: recoveryPreview({ status: 'ready', outcome: 'not_applied' }) });
        },
      },
      {
        method: 'GET',
        path: '/api/actions/recovery-previews/22222222-2222-2222-2222-222222222222',
        respond: () =>
          jsonOk({ data: recoveryPreview({ status: 'ready', outcome: 'not_applied' }) }),
      },
      {
        method: 'POST',
        path: '/api/actions/recovery-previews/22222222-2222-2222-2222-222222222222/retry',
        respond: () =>
          new Response(
            JSON.stringify({
              error: {
                code: 'RECOVERY_PREVIEW_EXPIRED',
                message: 'This recovery review expired. Refresh it before trying again.',
              },
            }),
            { status: 409, headers: { 'content-type': 'application/json' } },
          ),
      },
    ]);
    renderScreen();

    await userEvent.click(await screen.findByRole('button', { name: /check and retry/i }));
    const dialog = await screen.findByRole(
      'dialog',
      { name: /review this failed archive/i },
      { timeout: 5000 },
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Archive 3' }));

    // The generic copy invites a retry that would 409 identically. An
    // expired review has to say so, close the retry, and offer the only
    // move that works.
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      /this review expired\. check gmail again/i,
    );
    expect(within(dialog).getByRole('button', { name: 'Archive 3' })).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('button', { name: /check gmail again/i }));
    await waitFor(() => expect(previewStarts).toBe(2));
  });

  it('shows a no-change outcome without a blind retry', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({
                id: 'no-change',
                action: 'archive',
                executionState: {
                  kind: 'failed',
                  actionId: '11111111-1111-1111-1111-111111111111',
                  rootActionId: '11111111-1111-1111-1111-111111111111',
                  requestedCount: 1,
                  errorCode: null,
                  resolution: 'review',
                },
              }),
            ],
            meta: META_BASE,
          }),
      },
      {
        method: 'POST',
        path: '/api/actions/11111111-1111-1111-1111-111111111111/recovery-preview',
        respond: () =>
          jsonOk({
            data: recoveryPreview({
              status: 'consumed',
              outcome: 'no_change_needed',
              targetCount: 0,
              verifiedCount: 0,
              remainingCount: 0,
            }),
          }),
      },
      {
        method: 'GET',
        path: '/api/actions/recovery-previews/22222222-2222-2222-2222-222222222222',
        respond: () =>
          jsonOk({
            data: recoveryPreview({
              status: 'consumed',
              outcome: 'no_change_needed',
              targetCount: 0,
              verifiedCount: 0,
              remainingCount: 0,
            }),
          }),
      },
    ]);
    renderScreen();

    await userEvent.click(await screen.findByRole('button', { name: /check and retry/i }));
    const dialog = await screen.findByRole('dialog', {}, { timeout: 5000 });
    expect(within(dialog).getByText(/nothing is left to retry/i)).toBeInTheDocument();
    expect(
      within(dialog)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Close']);
  });

  it('never exposes generic recovery for an unsubscribe failure', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({
                action: 'unsubscribe_failed',
                executionState: {
                  kind: 'failed',
                  actionId: '55555555-5555-5555-5555-555555555555',
                  rootActionId: '55555555-5555-5555-5555-555555555555',
                  requestedCount: 1,
                  errorCode: 'UNSUB_PROVIDER_ERROR',
                  resolution: 'support',
                },
              }),
            ],
            meta: META_BASE,
          }),
      },
    ]);
    renderScreen();

    expect(await screen.findByRole('link', { name: 'Contact support' })).toHaveAttribute(
      'href',
      '/settings/help',
    );
    expect(screen.queryByRole('button', { name: /check and retry/i })).toBeNull();
  });

  it('offers the real Gmail reconnect flow after fresh verification requires it', async () => {
    const assignSpy = vi.spyOn(window.location, 'assign').mockImplementation(() => undefined);
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({
                action: 'archive',
                executionState: {
                  kind: 'failed',
                  actionId: '11111111-1111-1111-1111-111111111111',
                  rootActionId: '11111111-1111-1111-1111-111111111111',
                  requestedCount: 1,
                  errorCode: 'GMAIL_REAUTH_REQUIRED',
                  resolution: 'review',
                },
              }),
            ],
            meta: META_BASE,
          }),
      },
      {
        method: 'POST',
        path: '/api/actions/11111111-1111-1111-1111-111111111111/recovery-preview',
        respond: () =>
          jsonOk({
            data: recoveryPreview({ status: 'verifying', outcome: null }),
          }),
      },
      {
        method: 'GET',
        path: '/api/actions/recovery-previews/22222222-2222-2222-2222-222222222222',
        respond: () =>
          jsonOk({
            data: recoveryPreview({
              status: 'failed',
              outcome: 'reconnect_required',
              errorCode: 'GMAIL_REAUTH_REQUIRED',
            }),
          }),
      },
    ]);
    renderScreen();

    await userEvent.click(await screen.findByRole('button', { name: /check and retry/i }));
    const dialog = await screen.findByRole('dialog', {}, { timeout: 5000 });
    // Anchored on the control it names: a bare /return to Activity/ stayed
    // green while the sentence pointed at a button that had been renamed.
    expect(within(dialog).getByText(/come back and choose Check again/i)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: /reconnect Gmail/i }));
    expect(assignSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        '/api/auth/google/connect-mailbox/start?reconnectMailboxId=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      ),
    );
  });
});

function recoveryPreview(
  partial: Partial<ActionRecoveryPreviewResult>,
): ActionRecoveryPreviewResult {
  return {
    previewId: '22222222-2222-2222-2222-222222222222',
    actionId: '11111111-1111-1111-1111-111111111111',
    rootActionId: '11111111-1111-1111-1111-111111111111',
    verb: 'archive',
    status: 'ready',
    outcome: 'not_applied',
    targetCount: 3,
    remainingCount: 3,
    alreadyAppliedCount: 0,
    unavailableCount: 0,
    verifiedCount: 3,
    errorCode: null,
    wakeAt: null,
    requiresNewWakeAt: false,
    expiresAt: new Date(NOW + 10 * 60 * 1000).toISOString(),
    recoveryActionId: null,
    ...partial,
  };
}

it.each(['checking', 'ready'] as const)(
  'returns recovery focus to its persistent entry after cancellation while %s',
  async (phase) => {
    let release: ((response: Response) => void) | undefined;
    let verificationPosts = 0;
    const failedAction = row({
      executionState: {
        kind: 'failed',
        actionId: '11111111-1111-1111-1111-111111111111',
        rootActionId: '11111111-1111-1111-1111-111111111111',
        requestedCount: 3,
        errorCode: 'GMAIL_RATE_LIMITED',
        resolution: 'review',
      },
    });
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [failedAction], meta: META_BASE }),
      },
      {
        method: 'POST',
        path: '/api/actions/11111111-1111-1111-1111-111111111111/recovery-preview',
        respond: () => {
          verificationPosts += 1;
          return new Promise<Response>((resolve) => {
            release = resolve;
          });
        },
      },
      {
        method: 'GET',
        path: '/api/actions/recovery-previews/22222222-2222-2222-2222-222222222222',
        respond: () => jsonOk({ data: recoveryPreview({}) }),
      },
    ]);
    renderScreen();
    const user = userEvent.setup();
    const trigger = await screen.findByRole('button', { name: 'Check and retry' });
    await user.click(trigger);
    const dialog = await screen.findByRole('dialog');
    if (phase === 'ready') {
      await act(async () => release?.(jsonOk({ data: recoveryPreview({}) })));
      await within(dialog).findByText('Still to do');
    }
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    if (phase === 'checking') {
      expect(trigger).toHaveAttribute('aria-disabled', 'true');
      await user.click(trigger);
      expect(verificationPosts).toBe(1);
      await act(async () => release?.(jsonOk({ data: recoveryPreview({}) })));
      await waitFor(() => expect(trigger).toHaveTextContent('Check and retry'));
      expect(trigger).toHaveFocus();
    }
    expect(verificationPosts).toBe(1);
  },
);

describe('ActivityScreen — B8 verb filter', () => {
  it('verb chip click drives router.replace with ?verb=', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [], meta: META_BASE }),
      },
    ]);
    renderScreen();
    const chips = await screen.findByRole('group', { name: 'Action' });
    expect(
      within(chips)
        .getAllByRole('button')
        .map((el) => el.textContent),
    ).toEqual([
      'All',
      'Archived',
      'Moved to Gmail Trash',
      'Unsubscribe requests',
      'Moved to Later',
      'Kept',
      'Follow-ups',
    ]);
    expect(within(chips).getByRole('button', { name: 'All' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    // Each verb carries its rows' colour as a dot; All has none.
    expect(chips.querySelectorAll('[data-chip-dot]')).toHaveLength(6);
    await userEvent.click(within(chips).getByRole('button', { name: /^Archived$/ }));
    expect(replaceMock).toHaveBeenCalledWith(expect.stringContaining('verb=archive'));
  });

  it('clicking the same verb twice deselects it (URL clears)', async () => {
    currentSearch = 'verb=archive';
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [], meta: { ...META_BASE, verbs: ['archive'] } }),
      },
    ]);
    renderScreen();
    const chips = await screen.findByRole('group', { name: 'Action' });
    const archivedChip = within(chips).getByRole('button', { name: /^Archived$/ });
    expect(archivedChip).toHaveAttribute('aria-pressed', 'true');
    expect(within(chips).getByRole('button', { name: 'All' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await userEvent.click(archivedChip);
    expect(replaceMock).toHaveBeenCalledWith(expect.not.stringContaining('verb='));
  });

  it('All clears every verb', async () => {
    currentSearch = 'verb=archive,delete';
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [], meta: { ...META_BASE, verbs: ['archive', 'delete'] } }),
      },
    ]);
    renderScreen();
    const chips = await screen.findByRole('group', { name: 'Action' });
    await userEvent.click(within(chips).getByRole('button', { name: 'All' }));
    expect(replaceMock).toHaveBeenLastCalledWith('/activity');
  });
});

describe('ActivityScreen — B9 sender search', () => {
  it('debounced typing eventually pushes ?sender_q=', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [], meta: META_BASE }),
      },
    ]);
    renderScreen();
    const input = await screen.findByLabelText(/search sender/i);
    await userEvent.type(input, 'aber');
    await waitFor(
      () => expect(replaceMock).toHaveBeenCalledWith(expect.stringContaining('sender_q=aber')),
      { timeout: 1000 },
    );
  });
});

describe('ActivityScreen — B10 date range', () => {
  it('typing into the From input pushes ?date_from=', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [], meta: META_BASE }),
      },
    ]);
    renderScreen();
    const filters = await openFilters();
    const fromInput = within(filters)
      .getByText('From')
      .parentElement!.querySelector('input[type="date"]') as HTMLInputElement;
    expect(fromInput).toBeInTheDocument();
    await userEvent.type(fromInput, '2026-05-01');
    await waitFor(() =>
      expect(replaceMock).toHaveBeenCalledWith(expect.stringContaining('date_from=')),
    );
  });
});

describe('ActivityScreen — B7 multi-select + bulk undo', () => {
  it('waits for selected reversals, preserves unselected rows, and exposes partial failure', async () => {
    const finish = new Map<string, (response: Response) => void>();
    const completed = new Set<string>();
    const posts: string[] = [];
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: ['one', 'two', 'three'].map((id) =>
              row({
                id,
                undoState: completed.has(id)
                  ? { kind: 'executed', executedAt: new Date(NOW).toISOString() }
                  : { kind: 'available', token: id, expiresAt: '2099-01-01T00:00:00Z' },
              }),
            ),
            meta: META_BASE,
          }),
      },
      {
        method: 'POST',
        path: /^\/api\/undo\/(one|two|three)\/action$/,
        respond: (_req, url) => {
          const id = url.pathname.split('/')[3]!;
          posts.push(id);
          return jsonOk({ data: { actionId: id, reverted: false } });
        },
      },
      {
        method: 'GET',
        path: /^\/api\/actions\/(one|two|three)$/,
        respond: (_req, url) =>
          new Promise<Response>((resolve) => {
            finish.set(url.pathname.split('/')[3]!, resolve);
          }),
      },
    ]);
    renderScreen();
    const boxes = await screen.findAllByRole('checkbox', { name: /Select activity row/ });
    await userEvent.click(boxes[0]!);
    await userEvent.click(boxes[1]!);
    await userEvent.click(screen.getByRole('button', { name: 'Undo 2 actions' }));
    await waitFor(() => expect(finish.size).toBe(2));
    expect(posts.sort()).toEqual(['one', 'two']);
    expect(screen.getAllByRole('button', { name: /Undoing/ })).toHaveLength(3);
    expect(boxes[2]).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Clear' })).toBeDisabled();
    completed.add('one');
    await act(async () =>
      finish.get('one')!(
        jsonOk({ data: { status: 'done', undoRevertedAt: new Date(NOW).toISOString() } }),
      ),
    );
    await screen.findByText(/^Undone$/);
    expect(screen.getByText('2 actions selected')).toBeInTheDocument();
    await act(async () =>
      finish.get('two')!(jsonOk({ data: { status: 'failed', affectedCount: 0 } })),
    );
    expect(await screen.findByRole('button', { name: /Try again/ })).toBeInTheDocument();
    expect(screen.getByText(/1 of 2 undos completed/)).toBeInTheDocument();
    expect(screen.getAllByText(/^Undone$/)).toHaveLength(1);
    expect(posts).not.toContain('three');
    expect(boxes[2]).toBeEnabled();
  });

  it('offers selection only for actions with an available, unexpired Undo', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({
                id: 'eligible',
                undoState: {
                  kind: 'available',
                  token: 'eligible',
                  expiresAt: '2099-01-01T00:00:00Z',
                },
              }),
              row({
                id: 'undone',
                undoState: { kind: 'executed', executedAt: new Date(NOW).toISOString() },
              }),
              row({
                id: 'expired',
                undoState: { kind: 'expired', expiredAt: new Date(NOW).toISOString() },
              }),
              row({
                id: 'stale-available',
                undoState: { kind: 'available', token: 'past', expiresAt: '2000-01-01T00:00:00Z' },
              }),
              row({ id: 'unavailable' }),
            ],
            meta: META_BASE,
          }),
      },
    ]);
    renderScreen();
    await waitFor(() =>
      expect(screen.getAllByRole('checkbox', { name: /select activity row/i })).toHaveLength(1),
    );
    expect(screen.getByText('Select actions to undo together.')).toBeInTheDocument();
    const checkbox = screen.getByRole('checkbox', { name: /select activity row/i });
    await userEvent.click(checkbox);
    expect(screen.getByRole('button', { name: 'Undo 1 action' })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(checkbox).not.toBeChecked();
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).not.toBeInTheDocument();
  });

  it('drops a selected action when refreshed data says it has been undone', async () => {
    let undone = false;
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({
                undoState: undone
                  ? { kind: 'executed', executedAt: new Date(NOW).toISOString() }
                  : { kind: 'available', token: 'refresh', expiresAt: '2099-01-01T00:00:00Z' },
              }),
            ],
            meta: META_BASE,
          }),
      },
    ]);
    const view = renderScreen();
    await userEvent.click(await screen.findByRole('checkbox', { name: /select activity row/i }));
    expect(screen.getByRole('button', { name: 'Undo 1 action' })).toBeEnabled();
    undone = true;
    await act(async () => {
      await view.client.invalidateQueries({ queryKey: ['activity'] });
    });
    await screen.findByText('Undone');
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Bulk actions' })).not.toBeInTheDocument(),
    );
    expect(
      screen.queryByRole('checkbox', { name: /select activity row/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('Select actions to undo together.')).not.toBeInTheDocument();
  });

  it('selecting a row reveals the bulk action bar with a count', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({
                undoState: {
                  kind: 'available',
                  token: '11111111-1111-1111-1111-111111111111',
                  expiresAt: '2099-01-01T00:00:00Z',
                },
              }),
            ],
            meta: META_BASE,
          }),
      },
    ]);
    renderScreen();
    const checkbox = await screen.findByRole('checkbox', { name: /select activity row/i });
    await userEvent.click(checkbox);
    // The selection and CTA both name the actions being undone.
    expect(screen.getByText('1 action selected')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /undo 1/i })).toBeInTheDocument();
  });
});

describe('ActivityScreen — B11 group by sender', () => {
  it('toggling the group chip pushes ?group=sender', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [], meta: META_BASE }),
      },
    ]);
    renderScreen();
    const filters = await openFilters();
    const groupChip = within(filters).getByRole('button', { name: 'Group by sender' });
    expect(groupChip).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(groupChip);
    expect(replaceMock).toHaveBeenCalledWith(expect.stringContaining('group=sender'));
  });

  it('?group=sender folds rows under one expandable sender header', async () => {
    currentSearch = 'group=sender';
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: ['g-1', 'g-2'].map((id, index) =>
              row({
                id,
                affectedCount: index + 3,
                undoState: { kind: 'available', token: id, expiresAt: '2099-01-01T00:00:00Z' },
              }),
            ),
            meta: META_BASE,
          }),
      },
    ]);
    renderScreen();
    const header = await screen.findByRole('button', { name: /Sender One/ });
    expect(header).toHaveAttribute('aria-expanded', 'false');
    expect(header).toHaveTextContent('2 actions · 7 emails');
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    await userEvent.click(header);
    expect(header).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByRole('checkbox', { name: /select activity row/i })).toHaveLength(2);
  });
});

// ── U27 — D57 rule attribution + infinite scroll ─────────────────────

describe('ActivityScreen — D57 rule attribution', () => {
  it('offers bounded feedback only for confirmed Autopilot outcomes', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({
                source: 'autopilot',
                feedbackRating: 'expected',
                reviewOutcome: 'completed',
              }),
              row({
                id: 'unsubscribe-intent-1',
                source: 'autopilot',
                action: 'unsubscribe',
                reviewOutcome: null,
              }),
              row({
                id: 'skipped-2',
                source: 'autopilot',
                reviewOutcome: 'skipped',
              }),
              row({
                id: 'protected-3',
                source: 'autopilot',
                reviewOutcome: 'protected',
              }),
              row({ id: 'manual-2', source: 'manual' }),
            ],
            meta: META_BASE,
          }),
      },
    ]);
    renderScreen();

    const group = await screen.findByRole('group', { name: /match what you expected/i });
    expect(screen.getAllByRole('group', { name: /match what you expected/i })).toHaveLength(1);
    expect(within(group).getByRole('button', { name: 'Expected' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getAllByText('Dismissed by you').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Skipped — sender was Protected').length).toBeGreaterThan(0);
  });

  // D245 (founder decision D3): an action of yours skipped because the
  // sender became Protected before it ran gets one line — no Undo, no count.
  it('shows your action skipped as Protected as one line, with nothing to undo', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({
                id: 'job-skip-1',
                source: 'manual',
                action: 'delete',
                affectedCount: 0,
                reviewOutcome: 'protected',
                undoState: { kind: 'unavailable' },
              }),
            ],
            meta: META_BASE,
          }),
      },
    ]);
    renderScreen();

    const [label] = await screen.findAllByText('Skipped — sender was Protected');
    const line = label!.closest('li')!;
    expect(within(line).getByText('By you')).toBeInTheDocument();
    expect(within(line).queryByRole('button', { name: /^Undo/ })).toBeNull();
    expect(within(line).queryByRole('button', { name: /check and retry/i })).toBeNull();
    // It changed nothing: no count, and never the verb's done label.
    expect(line.textContent).not.toMatch(/\b0 emails?\b|Moved to Gmail Trash|Deleted/);
  });

  it('renders "by Autopilot · <rule name>" for autopilot rows with a rule', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({
                source: 'autopilot',
                rule: {
                  id: '22222222-2222-2222-2222-222222222222',
                  name: 'Newsletter graveyard',
                },
              }),
            ],
            meta: META_BASE,
          }),
      },
    ]);
    renderScreen();
    await waitFor(() =>
      expect(screen.getByText('By Autopilot · Newsletter graveyard')).toBeInTheDocument(),
    );
  });

  it('falls back to plain "by Autopilot" when the rule was deleted (rule=null)', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({ data: [row({ source: 'autopilot', rule: null })], meta: META_BASE }),
      },
    ]);
    renderScreen();
    await waitFor(() => expect(screen.getByText('By Autopilot')).toBeInTheDocument());
  });

  it('keeps the "via <source>" form for non-autopilot, non-manual rows', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({ source: 'triage' })], meta: META_BASE }),
      },
    ]);
    renderScreen();
    await waitFor(() => expect(screen.getByText('Via Triage')).toBeInTheDocument());
  });

  it('reads manual rows as "by you", not the raw source enum (QA-archive-20260828-06)', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({ source: 'manual' })], meta: META_BASE }),
      },
    ]);
    renderScreen();
    await waitFor(() => expect(screen.getByText('By you')).toBeInTheDocument());
    expect(screen.queryByText(/via Manual/i)).not.toBeInTheDocument();
  });

  it('names the connected app a change was prepared in', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [row({ source: 'manual', connectedApp: { name: 'Claude' } })],
            meta: META_BASE,
          }),
      },
    ]);
    renderScreen();
    await waitFor(() => expect(screen.getByText('By you, via Claude')).toBeInTheDocument());
  });

  it('says "a connected app" when the app gave no name', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [row({ source: 'manual', connectedApp: { name: null } })],
            meta: META_BASE,
          }),
      },
    ]);
    renderScreen();
    await waitFor(() =>
      expect(screen.getByText('By you, via a connected app')).toBeInTheDocument(),
    );
  });

  it('renders an app name that looks like markup as plain text', async () => {
    const name = '<img src=x onerror=alert(1)>';
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({ data: [row({ source: 'manual', connectedApp: { name } })], meta: META_BASE }),
      },
    ]);
    const { container } = renderScreen();
    await waitFor(() => expect(screen.getByText(`By you, via ${name}`)).toBeInTheDocument());
    expect(container.querySelector('img[src="x"]')).toBeNull();
  });
  it('names the app, not the person, for a change the app made with no confirmation', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({ source: 'manual', action: 'marked_protected', actingApp: { name: 'Claude' } }),
            ],
            meta: META_BASE,
          }),
      },
    ]);
    renderScreen();
    await waitFor(() => expect(screen.getByText('By Claude')).toBeInTheDocument());
    expect(screen.queryByText('By you')).not.toBeInTheDocument();
  });

  it('says which app undid an action', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({
                undoState: { kind: 'executed', executedAt: new Date(NOW).toISOString() },
                undoneByApp: { name: 'Claude' },
              }),
            ],
            meta: META_BASE,
          }),
      },
    ]);
    renderScreen();
    await waitFor(() => expect(screen.getByText('Undone via Claude')).toBeInTheDocument());
  });
});

describe('ActivityScreen — U27 infinite scroll', () => {
  it('appends the next page on "Load more" and then shows the end marker', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: (_req, url) => {
          const cursor = url.searchParams.get('cursor');
          if (!cursor) {
            return jsonOk({
              data: [row({ id: 'p1-1' })],
              meta: {
                ...META_BASE,
                pagination: { nextCursor: 'cursor-page-2', hasMore: true, limit: 25 },
              },
            });
          }
          expect(cursor).toBe('cursor-page-2');
          return jsonOk({
            data: [
              row({
                id: 'p2-1',
                sender: {
                  senderKey: 'sk-2',
                  displayName: 'Sender Two',
                  email: 'two@example.com',
                  domain: 'example.com',
                  brandMark: false,
                },
              }),
            ],
            meta: META_BASE,
          });
        },
      },
    ]);
    renderScreen();
    // Page 1 rendered + load-more affordance present (hasMore=true).
    await waitFor(() => expect(screen.getByText('Sender One')).toBeInTheDocument());
    const loadMore = screen.getByRole('button', { name: /^load more$/i });
    await userEvent.click(loadMore);
    // Page 2 appends below page 1 — both rows visible.
    await waitFor(() => expect(screen.getByText('Sender Two')).toBeInTheDocument());
    expect(screen.getByText('Sender One')).toBeInTheDocument();
    // Page 2's nextCursor=null → end-of-list marker with the loaded count.
    await waitFor(() =>
      expect(screen.getByText(/end of activity · 2 actions shown/i)).toBeInTheDocument(),
    );
    expect(screen.queryByRole('button', { name: /^load more$/i })).not.toBeInTheDocument();
  });

  it('shows the end-of-list marker instead of Load more on a single full page', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({})], meta: META_BASE }),
      },
    ]);
    renderScreen();
    await waitFor(() =>
      expect(screen.getByText(/end of activity · 1 action shown/i)).toBeInTheDocument(),
    );
    expect(screen.queryByRole('button', { name: /^load more$/i })).not.toBeInTheDocument();
  });

  // D211 partial-error — the edge state this slice promotes to
  // required: page 1 loaded, page 2 did not. The amber inline retry
  // must be scoped to NEXT-PAGE failures only (isFetchNextPageError);
  // a failed background refetch retains the rows and must not trip it.
  it('keeps loaded rows and renders the amber inline retry when fetchNextPage 5xx-fails', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: (_req, url) => {
          // Page 1 (no cursor) succeeds; the cursor'd next page 500s.
          if (url.searchParams.get('cursor')) return jsonServerError();
          return jsonOk({
            data: [row({ id: 'p1-1' })],
            meta: {
              ...META_BASE,
              pagination: { nextCursor: 'cursor-page-2', hasMore: true, limit: 25 },
            },
          });
        },
      },
    ]);
    renderScreen();
    await waitFor(() => expect(screen.getByText('Sender One')).toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: /^load more$/i }));
    // Amber inline retry renders in the tail region…
    const retry = await screen.findByRole('button', { name: /couldn[’']t load more/i });
    expect(retry).toBeInTheDocument();
    // …while the loaded page-1 rows stay on screen (no full-screen error).
    expect(screen.getByText('Sender One')).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: /couldn[’']t load your activity/i }),
    ).not.toBeInTheDocument();
  });

  it('does NOT show the amber retry when a background refetch fails (error is next-page-scoped)', async () => {
    let calls = 0;
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => {
          calls += 1;
          // First load succeeds with more pages available; the
          // background refetch of the loaded page then 500s — the
          // 1.5s in-flight poll / refetchOnWindowFocus failure class.
          if (calls === 1) {
            return jsonOk({
              data: [row({ id: 'p1-1' })],
              meta: {
                ...META_BASE,
                pagination: { nextCursor: 'cursor-page-2', hasMore: true, limit: 25 },
              },
            });
          }
          return jsonServerError();
        },
      },
    ]);
    const { client } = renderScreen();
    await waitFor(() => expect(screen.getByText('Sender One')).toBeInTheDocument());
    // Force the background refetch (no DOM trigger for focus/poll here).
    await act(() => client.refetchQueries({ queryKey: ['activity'] }));
    expect(calls).toBeGreaterThan(1);
    // refetchQueries resolves BEFORE the query observer notifies React —
    // flush a macrotask so the component has re-rendered with the
    // post-refetch error state. Without this the assertions below pass
    // vacuously (verified: the un-fixed `isError` gate shows the amber
    // one tick after refetchQueries resolves).
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    // Query-wide isError is now true with data retained — the rows stay,
    // the plain "Load more" affordance remains, and the amber
    // "Couldn't load more" retry must NOT render (pins the
    // isFetchNextPageError gate).
    expect(screen.getByText('Sender One')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^load more$/i })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /couldn[’']t load more/i }),
    ).not.toBeInTheDocument();
  });
});

describe('ActivityScreen — B12 Open in Gmail', () => {
  it('renders a per-row Gmail search link', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({})], meta: META_BASE }),
      },
    ]);
    renderScreen();
    const link = await screen.findByRole('link', { name: /gmail/i });
    expect(link).toHaveAttribute(
      'href',
      'https://mail.google.com/mail/?authuser=active%2Bmailbox%40example.com#search/from%3A%22one%40example.com%22',
    );
    expect(link.getAttribute('href')).not.toContain('/u/0');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAccessibleName('Open Sender One in Gmail');
  });
});

describe('ActivityScreen — D60 mobile filter drawer', () => {
  // useIsAtMost('sm') reads window.matchMedia('(max-width: 900px)'). Force
  // it to match so the mobile card + bottom-sheet layout renders.
  beforeEach(() => {
    vi.stubGlobal(
      'matchMedia',
      (query: string) =>
        ({
          matches: /max-width:\s*900px/.test(query),
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
          addListener: () => {},
          removeListener: () => {},
          onchange: null,
          dispatchEvent: () => false,
        }) as unknown as MediaQueryList,
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('opens the filters as a modal bottom sheet from the Filter trigger', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({ action: 'archive' })], meta: META_BASE }),
      },
    ]);
    renderScreen();

    const trigger = await screen.findByRole('button', { name: /^Filter/ });
    expect(trigger).toHaveStyle({ minHeight: '44px' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await userEvent.click(trigger);

    // The sheet is a modal dialog holding the fields + an explicit results button.
    const dialog = await screen.findByRole('dialog', { name: /activity filters/i });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByRole('button', { name: 'Autopilot' })).toHaveStyle({
      minHeight: '44px',
    });
    // The action filter lives on the page as 44px chips, not in the sheet.
    expect(within(dialog).queryByRole('button', { name: 'Archived' })).toBeNull();
    expect(
      within(screen.getByRole('group', { name: 'Action' })).getByRole('button', {
        name: 'Archived',
      }),
    ).toHaveStyle({ minHeight: '44px' });
    expect(within(dialog).getByRole('button', { name: /view results/i })).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: /view results/i }));
    expect(screen.queryByRole('dialog', { name: /activity filters/i })).toBeNull();
    expect(trigger).toHaveFocus();
  });

  // The mobile card computes its own `sourceAttribution` independently of
  // the desktop grid's inline ternary (QA-archive-20260828-06) — this
  // pins the mobile copy too, since nothing else does.
  it('reads manual rows as "by you" on the mobile card as well as desktop', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({ source: 'manual' })], meta: META_BASE }),
      },
    ]);
    renderScreen();
    await waitFor(() => expect(screen.getByText('By you')).toBeInTheDocument());
    expect(screen.queryByText(/via Manual/i)).not.toBeInTheDocument();
  });

  it('a source chip inside the drawer drives the filter URL', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({})], meta: META_BASE }),
      },
    ]);
    renderScreen();
    const dialog = await openFilters();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Autopilot' }));
    await waitFor(() =>
      expect(replaceMock).toHaveBeenCalledWith(expect.stringContaining('source=autopilot')),
    );
  });
});

describe('ActivityScreen — sender-first rows and coloured numbers', () => {
  it('raises each row as a card, with a teal Undo capsule and a labelled Gmail pill', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({
                id: 'a-card',
                undoState: {
                  kind: 'available',
                  token: 'tok-card',
                  expiresAt: new Date(NOW + 86_400_000).toISOString(),
                },
              }),
            ],
            meta: META_BASE,
          }),
      },
    ]);
    const { container } = renderScreen();
    await screen.findByText('Sender One');
    const card = container.querySelector<HTMLElement>('[data-activity-card]');
    expect(card?.style.background).toBe('var(--dm-card)');
    expect(card?.style.boxShadow).toBe('var(--dm-shadow-card)');
    const undo = screen.getByRole('button', { name: /^Undo/ });
    expect(undo).toHaveAttribute('data-undo-capsule');
    expect(undo.textContent).toContain('↺');
    expect(undo.style.color).toBe('var(--dm-primary)');
    // The link says where it goes; its name still names the sender.
    const gmail = screen.getByRole('link', { name: 'Open Sender One in Gmail' });
    expect(gmail).toHaveTextContent('Open in Gmail ↗');
  });

  it('leads each row with the sender name, the domain under it', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({ data: [row({ action: 'delete', affectedCount: 80 })], meta: META_BASE }),
      },
    ]);
    const { container } = renderScreen();
    const name = await screen.findByText('Sender One');
    expect(name).toHaveAttribute('data-row-sender');
    expect(name.nextElementSibling?.textContent).toBe('example.com');
    // The name leads; the action and its count come after it.
    const result = container.querySelector('[data-row-result]');
    expect(result).not.toBeNull();
    expect(name.compareDocumentPosition(result!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(name.closest('li')?.textContent).toMatch(/Sender One.*Deleted.*80 emails/);
  });

  it('colours the result line by outcome', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({
            data: [
              row({ id: 'a-1', action: 'delete' }),
              row({ id: 'a-2', action: 'unsubscribe_unconfirmed' }),
            ],
            meta: META_BASE,
          }),
      },
    ]);
    const { container } = renderScreen();
    await waitFor(() => expect(container.querySelectorAll('[data-row-result]')).toHaveLength(2));
    const colours = Array.from(
      container.querySelectorAll<HTMLElement>('[data-row-result]'),
      (el) => el.style.color,
    );
    expect(colours).toEqual(['var(--dm-danger-text)', 'var(--dm-amber)']);
  });

  it('activityResultColor: failure danger, unsettled amber, settled unsubscribe primary', () => {
    expect(activityResultColor(row({ action: 'unsubscribe_failed' }))).toBe(
      'var(--dm-danger-text)',
    );
    expect(
      activityResultColor(
        row({
          action: 'archive',
          executionState: { kind: 'failed' } as ActivityRowWire['executionState'],
        }),
      ),
    ).toBe('var(--dm-danger-text)');
    expect(activityResultColor(row({ action: 'unsubscribe_unavailable' }))).toBe('var(--dm-amber)');
    expect(activityResultColor(row({ action: 'unsubscribe_action_required' }))).toBe(
      'var(--dm-amber)',
    );
    expect(activityResultColor(row({ action: 'unsubscribe' }))).toBe('var(--dm-primary)');
    expect(activityResultColor(row({ action: 'archive' }))).toBe('var(--dm-fg)');
    expect(activityResultColor(row({ action: 'keep' }))).toBe('var(--dm-fg-muted)');
  });

  it('draws each window count in its verb’s colour', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [row({})], meta: META_BASE }),
      },
    ]);
    const { container } = renderScreen();
    await screen.findByRole('region', { name: 'Activity summary' });
    // STATS_BASE has no deletes: a zero is muted, not red.
    expect(
      container.querySelector<HTMLElement>('[data-summary-count="deleted"]')?.style.color,
    ).toBe('var(--dm-fg-muted)');
    cleanup();
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () =>
          jsonOk({ data: [row({})], meta: { ...META_BASE, stats: { ...STATS_BASE, deleted: 2 } } }),
      },
    ]);
    const second = renderScreen();
    await screen.findByRole('region', { name: 'Activity summary' });
    const tone = (key: string) =>
      second.container.querySelector<HTMLElement>(`[data-summary-count="${key}"]`)?.style.color;
    expect(tone('archived')).toBe('var(--dm-fg)');
    expect(tone('deleted')).toBe('var(--dm-danger-text)');
    expect(tone('unsubscribed')).toBe('var(--dm-amber)');
    expect(tone('later')).toBe('var(--dm-primary)');
    expect(tone('kept')).toBe('var(--dm-fg-muted)');
  });
});

it('suspends keyboard Undo and selection while earlier-filter rows are placeholders', async () => {
  let undoPosts = 0;
  let release: ((value: Response) => void) | undefined;
  installFetchStub([
    {
      method: 'GET',
      path: '/api/activity',
      respond: (req) =>
        new URL(req.url).searchParams.get('source') === 'autopilot'
          ? new Promise<Response>((resolve) => {
              release = resolve;
            })
          : jsonOk({
              data: [
                row({
                  undoState: {
                    kind: 'available',
                    token: '11111111-1111-4111-8111-111111111111',
                    expiresAt: '2099-01-01T00:00:00Z',
                  },
                }),
              ],
              meta: META_BASE,
            }),
    },
    {
      method: 'POST',
      path: /undo/,
      respond: () => {
        undoPosts += 1;
        return jsonOk({ data: {} });
      },
    },
  ]);
  const view = renderScreen();
  await screen.findByText('Sender One');
  const undo = screen.getByRole('button', { name: 'Undo' });
  undo.focus();
  expect(undo).toBeEnabled();
  currentSearch = 'source=autopilot';
  view.rerender(
    <QueryWrapper client={view.client}>
      <ActivityScreen />
    </QueryWrapper>,
  );
  await waitFor(() => expect(undo).toBeDisabled());
  expect(undo.closest('[inert]')).not.toBeNull();
  fireEvent.click(undo);
  fireEvent.click(screen.getByRole('checkbox', { name: /select activity row/i }));
  await userEvent.keyboard('{Enter}');
  expect(undoPosts).toBe(0);
  expect(screen.queryByRole('region', { name: 'Bulk actions' })).not.toBeInTheDocument();
  await act(async () =>
    release?.(jsonOk({ data: [], meta: { ...META_BASE, source: 'autopilot' } })),
  );
  await waitFor(() => expect(screen.queryByText('Sender One')).not.toBeInTheDocument());
});

it('suspends recovery verification while the dialog belongs to earlier-filter placeholders', async () => {
  let recoveryPosts = 0;
  let release: ((value: Response) => void) | undefined;
  const failedAction = row({
    executionState: {
      kind: 'failed',
      actionId: '11111111-1111-1111-1111-111111111111',
      rootActionId: '11111111-1111-1111-1111-111111111111',
      requestedCount: 3,
      errorCode: 'GMAIL_RATE_LIMITED',
      resolution: 'review',
    },
  });
  installFetchStub([
    {
      method: 'GET',
      path: '/api/activity',
      respond: (req) =>
        new URL(req.url).searchParams.get('source') === 'autopilot'
          ? new Promise<Response>((resolve) => {
              release = resolve;
            })
          : jsonOk({ data: [failedAction], meta: META_BASE }),
    },
    {
      method: 'POST',
      path: '/api/actions/11111111-1111-1111-1111-111111111111/recovery-preview',
      respond: () => {
        recoveryPosts += 1;
        return jsonOk({ data: recoveryPreview({ status: 'verifying', outcome: null }) });
      },
    },
    {
      method: 'GET',
      path: '/api/actions/recovery-previews/22222222-2222-2222-2222-222222222222',
      respond: () =>
        jsonOk({
          data: recoveryPreview({
            status: 'failed',
            outcome: 'uncertain',
            errorCode: 'GMAIL_RATE_LIMITED',
          }),
        }),
    },
  ]);
  const view = renderScreen();
  await userEvent.click(await screen.findByRole('button', { name: 'Check and retry' }));
  const dialog = await screen.findByRole('dialog');
  const retry = await within(dialog).findByRole('button', { name: 'Check Gmail again' });
  expect(recoveryPosts).toBe(1);
  currentSearch = 'source=autopilot';
  view.rerender(
    <QueryWrapper client={view.client}>
      <ActivityScreen />
    </QueryWrapper>,
  );
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Check and retry' })).toBeDisabled(),
  );
  await userEvent.click(retry);
  expect(recoveryPosts).toBe(1);
  await act(async () =>
    release?.(jsonOk({ data: [], meta: { ...META_BASE, source: 'autopilot' } })),
  );
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});

describe('Activity filters — overlapping edits', () => {
  it('retains an outcome when a date preset is picked before the route snapshot updates', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [], meta: META_BASE }),
      },
    ]);
    renderScreen();
    const dialog = await openFilters();
    await userEvent.click(within(dialog).getByRole('button', { name: 'To review' }));
    await userEvent.click(within(dialog).getByRole('button', { name: '7 days' }));
    const result = new URL(replaceMock.mock.lastCall![0], 'http://localhost');
    expect(result.searchParams.get('outcome')).toBe('failed');
    expect(result.searchParams.get('window')).toBe('7d');
  });
  it('uses a restored browser URL for the next edit and preserves unrelated parameters and hash', async () => {
    installFetchStub([
      {
        method: 'GET',
        path: '/api/activity',
        respond: () => jsonOk({ data: [], meta: META_BASE }),
      },
    ]);
    renderScreen();
    const dialog = await openFilters();
    nativeReplaceState(
      null,
      '',
      '/activity?outcome=failed&source=manual&sender_q=example&group=sender&context=review&date_from=2026-05-20#history',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: '7 days' }));
    const result = new URL(replaceMock.mock.lastCall![0], 'http://localhost');
    expect(result.searchParams.get('outcome')).toBe('failed');
    expect(result.searchParams.get('source')).toBe('manual');
    expect(result.searchParams.get('sender_q')).toBe('example');
    expect(result.searchParams.get('group')).toBe('sender');
    expect(result.searchParams.get('context')).toBe('review');
    expect(result.searchParams.has('date_from')).toBe(false);
    expect(result.hash).toBe('#history');
  });
});
