'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

import { WS1_COPY } from '@declutrmail/shared/copy/launch';
import {
  fillStory,
  fillStoryList,
  indiaFaqAnswer,
  launchPriceDisplay,
  passAmount,
  pricePromiseLines,
  promoBanner,
  refundLine,
} from '@declutrmail/shared/entitlements';

import { PricingTrustSlot } from '@/features/marketing/trust/pricing-trust-slot';
import { ProWaitlistForm } from '@/features/marketing/waitlist/pro-waitlist-form';
import { track } from '@/lib/posthog';

import { navigateToCheckout, navigateToFreeApp } from './cta';

const COLLAPSE_AFTER = 4;

export function PricingStory({
  locale,
  now,
  rupeePurchasesOpen = false,
  inrPaused = false,
}: {
  locale: 'usd' | 'inr';
  now: string;
  /** India Paddle prices are configured and this server can sign checkout geo. */
  rupeePurchasesOpen?: boolean;
  /** This visitor is in India and rupee checkout is not open. Prices stay USD. */
  inrPaused?: boolean;
}) {
  const router = useRouter();
  const push = (path: string) => router.push(path);
  const banner = promoBanner(new Date(now));
  const prices = launchPriceDisplay(locale);
  const h1 = fillStory(WS1_COPY['pricing.h1.passOn'], locale);
  const cards = [
    {
      id: 'free' as const,
      name: fillStory(WS1_COPY['pricing.free.name'], locale),
      tagline: fillStory(WS1_COPY['pricing.free.tagline'], locale),
      price: prices.free.amount,
      suffix: '',
      renewal: fillStory(WS1_COPY['pricing.free.renewal'], locale),
      features: fillStoryList(WS1_COPY['pricing.free.features'], locale),
      cta: fillStory(WS1_COPY['pricing.free.cta'], locale),
      expand: null,
      paid: false,
    },
    {
      id: 'pass' as const,
      name: fillStory(WS1_COPY['pricing.pass.name'], locale),
      tagline: fillStory(WS1_COPY['pricing.pass.tagline'], locale),
      price: passAmount(locale),
      suffix: fillStory(WS1_COPY['pricing.pass.priceSuffix'], locale),
      renewal: fillStory(WS1_COPY['pricing.pass.renewal'], locale),
      features: fillStoryList(WS1_COPY['pricing.pass.features'], locale),
      cta: fillStory(WS1_COPY['pricing.pass.cta'], locale),
      expand: null,
      paid: true,
    },
    {
      id: 'plus' as const,
      name: fillStory(WS1_COPY['pricing.plus.name'], locale),
      tagline: fillStory(WS1_COPY['pricing.plus.tagline'], locale),
      price: prices.plus.amount,
      suffix: fillStory(WS1_COPY['pricing.plus.priceSuffix'], locale),
      renewal: fillStory(WS1_COPY['pricing.plus.renewal'], locale),
      features: fillStoryList(WS1_COPY['pricing.plus.features'], locale),
      cta: fillStory(WS1_COPY['pricing.plus.cta'], locale),
      expand: fillStory(WS1_COPY['pricing.features.expand'], locale),
      paid: true,
    },
  ];

  const faqs = [
    {
      q: fillStory(WS1_COPY['pricing.faq.charged.q'], locale),
      a: fillStory(WS1_COPY['pricing.faq.charged.a'], locale),
    },
    {
      q: fillStory(WS1_COPY['pricing.faq.refunds.q'], locale),
      a: fillStory(WS1_COPY['pricing.faq.refunds.a'], locale),
      refundLink: true,
    },
    {
      q: fillStory(WS1_COPY['pricing.faq.passEnds.q'], locale),
      a: fillStory(WS1_COPY['pricing.faq.passEnds.a'], locale),
    },
    {
      q: fillStory(WS1_COPY['pricing.faq.taxes.q'], locale),
      a: fillStory(WS1_COPY['pricing.faq.taxes.a'], locale),
    },
    {
      q: fillStory(WS1_COPY['pricing.faq.india.q'], locale),
      a: indiaFaqAnswer('inr', inrPaused || !rupeePurchasesOpen),
    },
  ];

  return (
    <div className="dm-pricing" data-testid="pricing-story">
      <header className="dm-pricing-head">
        <h1>{h1}</h1>
        <p>{fillStory(WS1_COPY['pricing.sub'], locale)}</p>
      </header>
      {inrPaused || (locale === 'inr' && !rupeePurchasesOpen) ? (
        <p className="dm-pricing-oauth">{WS1_COPY['pricing.inrPaused.notice']}</p>
      ) : null}
      {banner ? (
        <p className="dm-pricing-promo" data-testid="promo-banner">
          {banner}
        </p>
      ) : null}
      <div className="dm-pricing-tiers" data-count={cards.length} style={{ marginTop: 28 }}>
        {cards.map((card) => (
          <StoryCard
            key={card.id}
            card={card}
            highlighted={card.id === 'pass'}
            onCta={() => {
              if (card.id === 'free') return navigateToFreeApp(push);
              if (card.id === 'pass') {
                void track('pass_selected', { source: 'pricing' });
                void track('upgrade_cta_clicked', { source: 'pricing', plan: 'pass' });
                return navigateToCheckout(push, {
                  plan: 'plus',
                  cycle: 'annual',
                  offer: 'pass_onetime',
                });
              }
              void track('plus_selected', { source: 'pricing' });
              void track('upgrade_cta_clicked', { source: 'pricing', plan: 'plus' });
              return navigateToCheckout(push, { plan: 'plus', cycle: 'annual' });
            }}
          />
        ))}
      </div>
      <PricingTrustSlot />
      <p className="dm-pricing-pro-row">
        {fillStory(WS1_COPY['pricing.proRow'], locale)}{' '}
        <Link href="/pricing#pro-waitlist">
          {fillStory(WS1_COPY['pricing.proRow.link'], locale)}
        </Link>
      </p>
      <div className="dm-pricing-details">
        <section className="dm-pricing-panel">
          <h2>{fillStory(WS1_COPY['pricing.counts.title'], locale)}</h2>
          <ul>
            {fillStoryList(WS1_COPY['pricing.counts.body'], locale).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
        <section className="dm-pricing-panel" data-testid="price-promise">
          <h2>{fillStory(WS1_COPY['pricing.promise.title'], locale)}</h2>
          <ul>
            {pricePromiseLines().map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <Link href="/pricing/changelog">
            {fillStory(WS1_COPY['pricing.promise.changelogLink'], locale)}
          </Link>
        </section>
      </div>
      <section className="dm-pricing-faq">
        {faqs.map((faq) => (
          <div key={faq.q} className="dm-pricing-faq-item">
            <h2>{faq.q}</h2>
            <p>
              {faq.a}
              {faq.refundLink ? (
                <>
                  {' '}
                  <Link href="/refunds">{fillStory(WS1_COPY['cancel.refundLink'], locale)}</Link>
                </>
              ) : null}
            </p>
          </div>
        ))}
      </section>
      <section id="pro-waitlist" className="dm-pricing-panel dm-pricing-pro">
        <div>
          <h2>{fillStory(WS1_COPY['waitlist.pro.title'], locale)}</h2>
          <p>{fillStory(WS1_COPY['waitlist.pro.body'], locale)}</p>
        </div>
        <ProWaitlistForm source="pricing" />
      </section>
      <p className="dm-pricing-oauth">{fillStory(WS1_COPY['pricing.taxes'], locale)}</p>
    </div>
  );
}

function StoryCard({
  card,
  highlighted,
  onCta,
}: {
  card: {
    id: string;
    name: string;
    tagline: string;
    price: string;
    suffix: string;
    renewal: string;
    features: string[];
    cta: string;
    expand: string | null;
    paid: boolean;
  };
  highlighted: boolean;
  onCta: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const canCollapse = card.expand !== null && card.features.length > COLLAPSE_AFTER;
  return (
    <article
      className="dm-tier"
      data-highlighted={highlighted ? 'true' : 'false'}
      data-plan={card.id}
    >
      <div className="dm-tier-name">
        <h2>{card.name}</h2>
      </div>
      <p className="dm-tier-job">{card.tagline}</p>
      <p className="dm-tier-price">
        <span className="dm-tier-amount">
          <span>{card.price}</span>
          {card.suffix ? <span>{card.suffix}</span> : null}
        </span>
      </p>
      <p className="dm-tier-note">{card.renewal}</p>
      <ul className="dm-tier-features" data-features={canCollapse && !open ? 'collapsed' : 'open'}>
        {card.features.map((feature) => (
          <li key={feature}>
            <CheckGlyph />
            <span>{feature}</span>
          </li>
        ))}
      </ul>
      {canCollapse ? (
        <button type="button" className="dm-tier-expand" onClick={() => setOpen((value) => !value)}>
          {open ? fillStory(WS1_COPY['pricing.features.collapse']) : card.expand}
        </button>
      ) : null}
      <button
        type="button"
        className="dm-tier-cta"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void onCta().finally(() => setBusy(false));
        }}
      >
        {card.cta}
      </button>
      {card.paid ? (
        <p className="dm-tier-note">
          <Link href="/refunds">{refundLine()}</Link>
        </p>
      ) : null}
    </article>
  );
}

function CheckGlyph({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path
        d="M3.5 8.5l3 3 6-7"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
