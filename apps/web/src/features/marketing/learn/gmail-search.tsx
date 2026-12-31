'use client';

import { useState } from 'react';
import { TrackedCta } from '@/features/marketing/landing/tracked-cta';

type SearchScope = 'category:promotions' | 'is:unread' | '';

export function GmailSearch({ initialScope }: { initialScope: SearchScope }) {
  const [scope, setScope] = useState<string>(initialScope);
  const [age, setAge] = useState('1y');
  const [result, setResult] = useState<{ query: string; message: string }>();
  const query = [scope, `older_than:${age}`].filter(Boolean).join(' ');

  async function copySearch() {
    try {
      await navigator.clipboard.writeText(query);
      setResult({ query, message: 'Copied. Paste it into Gmail’s search box.' });
    } catch {
      setResult({ query, message: 'Select the search text above and copy it manually.' });
    }
  }

  return (
    <section className="dm-read-search" aria-labelledby="gmail-search-title">
      <h2 id="gmail-search-title">Build a Gmail search</h2>
      <p>Pick a smaller batch to review. You can copy the search without connecting Gmail.</p>
      <div className="dm-read-search-filters">
        <label>
          Look for
          <select
            value={scope}
            onChange={(e) => {
              setScope(e.target.value);
              setResult(undefined);
            }}
          >
            <option value="category:promotions">Promotions</option>
            <option value="is:unread">Unread messages</option>
            <option value="">All messages</option>
          </select>
        </label>
        <label>
          Older than
          <select
            value={age}
            onChange={(e) => {
              setAge(e.target.value);
              setResult(undefined);
            }}
          >
            <option value="6m">6 months</option>
            <option value="1y">1 year</option>
            <option value="2y">2 years</option>
            <option value="5y">5 years</option>
          </select>
        </label>
      </div>
      <div className="dm-read-search-output">
        <code aria-live="polite">{query}</code>
        <button type="button" className="dm-button-link" onClick={copySearch}>
          Copy search
        </button>
      </div>
      <div role="status">{result?.query === query ? result.message : null}</div>
      <p>
        Check the whole conversation before deleting. A match can include newer replies or a receipt
        you want to keep.
      </p>
      <p>
        Want to review one sender at a time?{' '}
        <TrackedCta placement="demo" cta="try_demo" href="/inbox-simulator?step=4">
          Try sample inbox
        </TrackedCta>
      </p>
    </section>
  );
}
