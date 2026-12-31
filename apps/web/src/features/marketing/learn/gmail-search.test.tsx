import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArticlePage } from './article-page';
import { HOW_TO_ARTICLES } from './how-to-content';

afterEach(() => vi.unstubAllGlobals());

describe('Gmail search in cleanup guides', () => {
  it('warns about starred replies before bulk selection', () => {
    for (const article of Object.values(HOW_TO_ARTICLES)) {
      const copy = JSON.stringify(article);
      expect(copy).not.toContain('leaves out email you starred');
      if (copy.includes('-is:starred'))
        expect(copy).toMatch(/conversation can still appear|starred replies/);
    }
  });
  it.each([
    ['delete-all-promotions-emails-gmail', 'category:promotions older_than:1y'],
    ['delete-all-unread-emails-gmail', 'is:unread older_than:1y'],
    ['delete-old-emails-gmail-by-date', 'older_than:1y'],
  ] as const)('gives %s a ready-to-copy search', (slug, query) => {
    render(<ArticlePage article={HOW_TO_ARTICLES[slug]} />);
    expect(screen.getByText(query, { selector: 'code' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Try sample inbox' })).toHaveAttribute(
      'href',
      '/inbox-simulator?step=4',
    );
  });
});

it('copies only the chosen operators and resets feedback when the search changes', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  render(<ArticlePage article={HOW_TO_ARTICLES['delete-all-unread-emails-gmail']} />);
  fireEvent.change(screen.getByLabelText('Older than'), { target: { value: '2y' } });
  fireEvent.click(screen.getByRole('button', { name: 'Copy search' }));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Copied'));
  expect(writeText).toHaveBeenCalledWith('is:unread older_than:2y');
  fireEvent.change(screen.getByLabelText('Look for'), { target: { value: '' } });
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  expect(screen.getByText('older_than:2y', { selector: 'code' })).toBeInTheDocument();
});

it('leaves selectable text if clipboard permission is denied', async () => {
  vi.stubGlobal('navigator', {
    clipboard: { writeText: vi.fn().mockRejectedValue(new Error('Denied')) },
  });
  render(<ArticlePage article={HOW_TO_ARTICLES['delete-all-promotions-emails-gmail']} />);
  fireEvent.click(screen.getByRole('button', { name: 'Copy search' }));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('copy it manually'));
  expect(
    screen.getByText('category:promotions older_than:1y', { selector: 'code' }),
  ).toBeInTheDocument();
});

it('uses both browser-restored filters for the displayed and copied search', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  render(<ArticlePage article={HOW_TO_ARTICLES['delete-all-promotions-emails-gmail']} />);
  const scope = screen.getByLabelText<HTMLSelectElement>('Look for');
  const age = screen.getByLabelText<HTMLSelectElement>('Older than');
  // Back navigation restores form controls without dispatching a change event.
  scope.value = 'is:unread';
  age.value = '2y';
  fireEvent(window, new Event('pageshow'));
  await waitFor(() =>
    expect(screen.getByText('is:unread older_than:2y', { selector: 'code' })).toBeInTheDocument(),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Copy search' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('is:unread older_than:2y'));
  expect(age.value).toBe('2y');
  expect(scope.value).toBe('is:unread');
});
