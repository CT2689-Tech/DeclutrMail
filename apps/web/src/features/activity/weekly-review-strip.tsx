import Link from 'next/link';

import { tokens } from '@declutrmail/shared';
import type { ActivityReviewOutcomeWire, ActivityWeeklyReviewWire } from '@/lib/api/activity';

import { OUTCOME_CHIPS } from './activity-filter-fields';

const { color, font, motion, radius, shadow, text } = tokens;

/**
 * Destination for one count. Carries the active sender filter so a
 * click narrows the same way the numbers were counted — without it the
 * strip silently dropped the filter and answered for the whole mailbox
 * (founder decision, 2026-08-19).
 */
export function outcomeHref(
  key: ActivityReviewOutcomeWire,
  review: Pick<ActivityWeeklyReviewWire, 'from' | 'to'>,
  senderQuery: string,
): string {
  const params = new URLSearchParams({
    window: '7d',
    outcome: key,
    date_from: review.from,
    date_to: review.to,
  });
  if (senderQuery) params.set('sender_q', senderQuery);
  return `/activity?${params.toString()}`;
}

/**
 * D246 seven-day review: one raised panel, the label, then all five
 * outcome tiles — a zero stays, muted, so the row never reflows. It shows
 * once the mailbox has any activity (this week or ever); a mailbox with
 * none leaves it to the list's empty state. Each tile opens exactly the
 * records it counts; the active one links back out
 * (`clearHref`).
 */
export function WeeklyReviewStrip({
  review,
  hasAnyActivity = false,
  error,
  onRetry,
  activeOutcome,
  clearHref,
  senderQuery = '',
}: {
  review: ActivityWeeklyReviewWire | null;
  /** The mailbox has activity outside this week — show the zeros too. */
  hasAnyActivity?: boolean;
  error: boolean;
  onRetry: () => void;
  activeOutcome: ActivityReviewOutcomeWire | null;
  /** Where the active chip goes — the current window without the outcome. */
  clearHref: string;
  /** The sender filter these counts were computed under. */
  senderQuery?: string;
}) {
  if (error && !review) {
    return (
      <div role="alert" style={{ fontSize: text.sm, color: color.fgMuted }}>
        Last 7 days couldn’t load.{' '}
        <button
          type="button"
          onClick={onRetry}
          style={{
            padding: 0,
            border: 'none',
            background: 'transparent',
            fontFamily: font.sans,
            fontSize: text.sm,
            fontWeight: 600,
            color: color.fg,
            cursor: 'pointer',
          }}
        >
          Try again
        </button>
      </div>
    );
  }
  if (!review) return null;
  const weekHasAny = OUTCOME_CHIPS.some(({ value }) => review[value] > 0);
  if (!weekHasAny && !hasAnyActivity) return null;
  return (
    <section
      aria-labelledby="weekly-review-heading"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: '14px 8px 8px',
        background: color.card,
        borderRadius: radius.lg,
        boxShadow: shadow.card,
      }}
    >
      <h2
        id="weekly-review-heading"
        style={{
          margin: 0,
          padding: '0 12px',
          fontSize: text.sm,
          fontWeight: 600,
          color: color.fg,
        }}
      >
        Last 7 days{senderQuery ? ' for this sender' : ''}
      </h2>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(112px, 1fr))',
          gap: 2,
        }}
      >
        {OUTCOME_CHIPS.map(({ value: key, label }) => {
          const isActive = activeOutcome === key;
          const count = review[key];
          const needsReview = key === 'failed' && count > 0;
          return (
            <Link
              key={key}
              href={isActive ? clearHref : outcomeHref(key, review, senderQuery)}
              aria-current={isActive ? 'page' : undefined}
              aria-label={`${count} ${label}${isActive ? ', showing — select to clear' : ''}`}
              data-outcome-tile={key}
              onMouseEnter={(e) => {
                if (!isActive) e.currentTarget.style.background = color.fill;
              }}
              onMouseLeave={(e) => {
                if (!isActive) e.currentTarget.style.background = 'transparent';
              }}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
                minHeight: 64,
                padding: '8px 12px 10px',
                borderRadius: radius.md,
                background: isActive ? color.primarySoft : 'transparent',
                fontFamily: font.sans,
                textDecoration: 'none',
                transition: `background ${motion.fast} ${motion.ease}`,
              }}
            >
              <span
                data-outcome-count={key}
                style={{
                  ...tokens.typography.stat,
                  color: needsReview ? color.amber : count === 0 ? color.fgMuted : color.fg,
                }}
              >
                {count.toLocaleString('en-US')}
              </span>
              <span style={{ fontSize: text.sm, color: isActive ? color.primary : color.fgMuted }}>
                {label}
              </span>
            </Link>
          );
        })}
      </div>
    </section>
  );
}
