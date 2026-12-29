import { beforeEach, describe, expect, test, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import api from './api';
import EventDetail from './EventDetail';

vi.mock('./api', () => ({ default: { get: vi.fn(), post: vi.fn() } }));

function renderDetail({ role = 'owner', status = 'failed_permanent' } = {}) {
  api.get.mockResolvedValue({
    data: {
      data: {
        id: 'evt_1',
        eventType: 'order.created',
        payload: { a: 1 },
        createdAt: '2026-11-18T10:00:00.000Z',
        deliveries: [{ id: 'del_1', status, endpoint: { url: 'https://a.example.com/hook' }, attempts: [] }],
      },
    },
  });
  render(<EventDetail eventId="evt_1" role={role} onBack={() => {}} onLogout={() => {}} />);
  return userEvent.setup();
}

const replayButton = () => screen.queryByRole('button', { name: 'Replay' });

beforeEach(() => {
  vi.resetAllMocks();
});

describe('Replay button', () => {
  test('replays the delivery and shows it as pending', async () => {
    const user = renderDetail();
    api.post.mockResolvedValue({ data: { data: { id: 'del_1', status: 'pending', attemptCount: 0 } } });

    await screen.findByText('failed_permanent');
    await user.click(replayButton());

    expect(api.post).toHaveBeenCalledWith('/api/dashboard/events/evt_1/deliveries/del_1/replay');
    expect(await screen.findByText('pending')).toBeInTheDocument();
    expect(replayButton()).not.toBeInTheDocument();
  });

  test('shows why the server refused', async () => {
    const user = renderDetail();
    api.post.mockRejectedValue({ response: { status: 409, data: { error: { message: 'The endpoint is disabled' } } } });

    await screen.findByText('failed_permanent');
    await user.click(replayButton());

    expect(await screen.findByText('The endpoint is disabled')).toBeInTheDocument();
    expect(replayButton()).toBeEnabled();
  });

  test.each(['pending', 'delivered', 'cancelled'])('is not shown for a %s delivery', async (status) => {
    renderDetail({ status });
    await screen.findByText(status);
    expect(replayButton()).not.toBeInTheDocument();
  });

  test('is not shown to a member', async () => {
    renderDetail({ role: 'member' });
    await screen.findByText('failed_permanent');
    expect(replayButton()).not.toBeInTheDocument();
  });
});
