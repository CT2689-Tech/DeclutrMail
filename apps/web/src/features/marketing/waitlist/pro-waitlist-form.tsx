'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';

import { WS1_COPY, WS3_COPY } from '@declutrmail/shared/copy/launch';
import type { WaitlistV1JoinResult } from '@declutrmail/shared/contracts';
import { fillStory } from '@declutrmail/shared/entitlements';

import { ApiError, apiPost } from '@/lib/api/client';
import { track } from '@/lib/posthog';

/** The public Pro waitlist. Every "Join the Pro waitlist" link lands on this form. */
export function ProWaitlistForm({ source }: { source: 'pricing' }) {
  const [email, setEmail] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'joined'>('idle');
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state !== 'idle') return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError(WS1_COPY['waitlist.error.invalid']);
      return;
    }
    setState('busy');
    setError(null);
    try {
      await apiPost<WaitlistV1JoinResult>('/api/v1/waitlist', {
        kind: 'pro',
        email: email.trim(),
        source,
      });
      setState('joined');
      void track('waitlist_joined', { tier_interest: 'pro', source });
    } catch (err) {
      setState('idle');
      setError(
        err instanceof ApiError && err.status === 429
          ? WS1_COPY['waitlist.error.rateLimited']
          : err instanceof ApiError && err.status === 400
            ? WS1_COPY['waitlist.error.invalid']
            : WS1_COPY['waitlist.error.generic'],
      );
    }
  }

  if (state === 'joined') {
    return <p role="status">{fillStory(WS1_COPY['waitlist.joined'])}</p>;
  }

  return (
    <form className="dm-pro-waitlist" onSubmit={onSubmit} noValidate>
      <label htmlFor="pro-waitlist-email">{WS1_COPY['waitlist.email.label']}</label>
      <div className="dm-pro-waitlist-row">
        <input
          id="pro-waitlist-email"
          type="email"
          name="email"
          autoComplete="email"
          required
          placeholder={WS1_COPY['waitlist.email.placeholder']}
          value={email}
          aria-invalid={error !== null}
          aria-describedby={error ? 'pro-waitlist-error' : undefined}
          onChange={(event) => setEmail(event.target.value)}
        />
        <button type="submit" disabled={state === 'busy'}>
          {state === 'busy' ? WS1_COPY['waitlist.busy'] : WS1_COPY['waitlist.submit']}
        </button>
      </div>
      {error ? (
        <p id="pro-waitlist-error" className="dm-pro-waitlist-error" role="alert">
          {error}
        </p>
      ) : null}
      <p className="dm-pro-waitlist-privacy">
        {WS3_COPY['ws3.notOnGmail.privacy'].split('Privacy Policy')[0]}
        <Link href="/privacy">Privacy Policy</Link>
        {WS3_COPY['ws3.notOnGmail.privacy'].split('Privacy Policy')[1]}
      </p>
    </form>
  );
}
