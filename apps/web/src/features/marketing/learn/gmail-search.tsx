'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { TrackedCta } from '@/features/marketing/landing/tracked-cta';

type SearchScope = 'category:promotions' | 'is:unread' | '';

function buildQuery(scope: string, age: string) {
  return [scope, `older_than:${age}`].filter(Boolean).join(' ');
}

export function GmailSearch({ initialScope }: { initialScope: SearchScope }) {
  const scope = useRef<HTMLSelectElement>(null);
  const age = useRef<HTMLSelectElement>(null);
  const [query, setQuery] = useState(() => buildQuery(initialScope, '1y'));
  const [result, setResult] = useState<{ query: string; message: string }>();

  // Back can restore both native selects without dispatching a change. Read
  // them together on hydration, on history return and again just before copy.
  const syncSearch = useCallback(() => {
    const current = buildQuery(scope.current?.value ?? initialScope, age.current?.value ?? '1y');
    setQuery(current);
    setResult(undefined);
    return current;
  }, [initialScope]);

  useEffect(() => {
    syncSearch();
    window.addEventListener('pageshow', syncSearch);
    return () => window.removeEventListener('pageshow', syncSearch);
  }, [syncSearch]);

  async function copySearch() {
    const current = syncSearch();
    try {
      await navigator.clipboard.writeText(current);
      setResult({ query: current, message: 'Copied. Paste it into Gmail’s search box.' });
    } catch {
      setResult({ query: current, message: 'Select the search text above and copy it manually.' });
    }
  }

  return (
    <section className="dm-read-search" aria-labelledby="gmail-search-title">
      <h2 id="gmail-search-title">Build a Gmail search</h2>
      <p>Pick a smaller batch to review. You can copy the search without connecting Gmail.</p>
      <div className="dm-read-search-filters">
        <label>
          Look for
          <select ref={scope} defaultValue={initialScope} onChange={syncSearch}>
            <option value="category:promotions">Promotions</option>
            <option value="is:unread">Unread messages</option>
            <option value="">All messages</option>
          </select>
        </label>
        <label>
          Older than
          <select ref={age} defaultValue="1y" onChange={syncSearch}>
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
