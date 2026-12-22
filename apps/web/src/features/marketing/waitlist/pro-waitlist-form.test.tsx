import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as ApiClient from '@/lib/api/client';
import { ApiError } from '@/lib/api/client';
import { ProWaitlistForm } from './pro-waitlist-form';

const { post, track } = vi.hoisted(() => ({ post: vi.fn(), track: vi.fn(async () => undefined) }));
vi.mock('@/lib/api/client', async (original) => ({
  ...(await original<typeof ApiClient>()),
  apiPost: post,
}));
vi.mock('@/lib/posthog', () => ({ track }));

function submit(email: string) {
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: email } });
  fireEvent.click(screen.getByRole('button', { name: 'Join the waitlist' }));
}

describe('ProWaitlistForm', () => {
  beforeEach(() => {
    post.mockReset();
    track.mockClear();
  });

  it('joins with the typed address and never puts it in analytics', async () => {
    post.mockResolvedValue({ data: { status: 'joined' } });
    render(<ProWaitlistForm source="pricing" />);
    submit(' someone@example.com ');
    expect(await screen.findByRole('status')).toHaveTextContent('You’re on the Pro waitlist.');
    expect(post).toHaveBeenCalledWith('/api/v1/waitlist', {
      kind: 'pro',
      email: 'someone@example.com',
      source: 'pricing',
    });
    expect(track).toHaveBeenCalledWith('waitlist_joined', {
      tier_interest: 'pro',
      source: 'pricing',
    });
  });

  it('rejects a bad address without calling the API', () => {
    render(<ProWaitlistForm source="pricing" />);
    submit('nope');
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid email address.');
    expect(post).not.toHaveBeenCalled();
  });

  it.each([
    [new ApiError(429, null, 'x'), 'Too many tries. Wait a minute and try again.'],
    [new Error('offline'), 'Couldn’t join the waitlist. Try again.'],
  ])('never claims success on failure', async (failure, message) => {
    post.mockRejectedValue(failure);
    render(<ProWaitlistForm source="pricing" />);
    submit('someone@example.com');
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.queryByRole('status')).toBeNull();
    expect(track).not.toHaveBeenCalled();
  });
});
