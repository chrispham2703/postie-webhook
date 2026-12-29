import { beforeEach, describe, expect, test, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import api from './api';
import Setup from './Setup';

vi.mock('./api', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn() }, setToken: vi.fn() }));

const APP = { id: 'app_111', name: 'Chris Demo' };
const EP = { id: 'ep_1', appId: 'app_111', url: 'https://old.example.com/hook', filterTypes: [], disabled: false };

// What the three list endpoints return.
function mockLists({ apps = [APP], endpoints = [EP], keys = [] } = {}) {
  api.get.mockImplementation((url) => {
    const data = { '/api/dashboard/applications': apps, '/api/dashboard/endpoints': endpoints, '/api/api-keys': keys }[url];
    return Promise.resolve({ data: { data } });
  });
}

function renderSetup(role = 'owner') {
  const user = userEvent.setup();
  render(<Setup role={role} onOpenEvents={() => {}} onLogout={() => {}} />);
  return user;
}

const row = (url) => screen.getByText(url).closest('li');

beforeEach(() => {
  vi.resetAllMocks();
});

describe('Setup page', () => {
  test('shows the application id, and the sample curl uses it instead of the placeholder', async () => {
    mockLists({ endpoints: [] });
    api.post.mockResolvedValue({ data: { data: { key: 'postie_testkey' } } });
    const user = renderSetup();

    expect(await screen.findByText('app_111')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Key name'), 'Prod');
    await user.click(screen.getByRole('button', { name: 'Create API key' }));

    const curl = await screen.findByText(/curl -X POST/);
    expect(curl).toHaveTextContent('"appId": "app_111"');
    expect(curl).not.toHaveTextContent('<your application id>');
  });

  test('with several applications the example follows the one picked', async () => {
    mockLists({ apps: [APP, { id: 'app_222', name: 'Second' }], endpoints: [] });
    api.post.mockResolvedValue({ data: { data: { key: 'postie_testkey' } } });
    const user = renderSetup();

    await screen.findByText('app_222');
    await user.type(screen.getByLabelText('Key name'), 'Prod');
    await user.click(screen.getByRole('button', { name: 'Create API key' }));
    await user.selectOptions(await screen.findByLabelText('Application for the example'), 'app_222');

    expect(screen.getByText(/curl -X POST/)).toHaveTextContent('"appId": "app_222"');
  });

  test('Edit then Save sends the new URL and updates the row, noting the signing secret is unchanged', async () => {
    mockLists();
    api.patch.mockResolvedValue({ data: { data: { ...EP, url: 'https://new.example.com/hook' } } });
    const user = renderSetup();

    await screen.findByText(EP.url);
    await user.click(within(row(EP.url)).getByRole('button', { name: 'Edit' }));
    const input = within(row(EP.url)).getByLabelText('Endpoint URL');
    await user.clear(input);
    await user.type(input, 'https://new.example.com/hook');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(api.patch).toHaveBeenCalledWith('/api/dashboard/endpoints/ep_1', { url: 'https://new.example.com/hook', filterTypes: [] });
    expect(await screen.findByText('https://new.example.com/hook')).toBeInTheDocument();
    expect(screen.queryByText(EP.url)).not.toBeInTheDocument();
    expect(screen.getByText(/signing secret stays the same/i)).toBeInTheDocument();
  });

  test('Disable asks first: Cancel sends nothing, confirming sends { disabled: true }', async () => {
    mockLists();
    api.patch.mockResolvedValue({ data: { data: { ...EP, disabled: true } } });
    const user = renderSetup();

    await screen.findByText(EP.url);
    await user.click(within(row(EP.url)).getByRole('button', { name: 'Disable' }));
    expect(screen.getByText(/cancelled for good/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(api.patch).not.toHaveBeenCalled();

    await user.click(within(row(EP.url)).getByRole('button', { name: 'Disable' }));
    await user.click(screen.getByRole('button', { name: 'Yes, disable' }));

    expect(api.patch).toHaveBeenCalledWith('/api/dashboard/endpoints/ep_1', { disabled: true });
    expect(await screen.findByText(/· disabled/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
  });

  test('a member sees no Edit or Disable', async () => {
    mockLists();
    renderSetup('member');

    await screen.findByText(EP.url);
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Disable' })).not.toBeInTheDocument();
  });

  test('after Add endpoint the box names the URL, the list shows it and the checklist ticks, before Done and without a reload', async () => {
    mockLists({ endpoints: [] });
    const created = { id: 'ep_new', appId: 'app_111', url: 'https://mine.example.com/hook', filterTypes: [], disabled: false };
    api.post.mockResolvedValue({ data: { data: { ...created, secret: 'whsec_abc' } } });
    const user = renderSetup();

    await screen.findByText('app_111');
    const step = () => screen.getByText(/Add an endpoint to receive webhooks/).closest('li');
    expect(step()).not.toHaveClass('is-done');

    await user.type(screen.getByLabelText('Endpoint URL'), created.url);
    const getsBefore = api.get.mock.calls.length;
    await user.click(screen.getByRole('button', { name: 'Add endpoint' }));

    expect(await screen.findByLabelText('signing secret')).toHaveValue('whsec_abc');
    expect(screen.getByText(/Signing secret for/)).toHaveTextContent(created.url);
    expect(screen.getAllByText(created.url).length).toBeGreaterThanOrEqual(2); // in the label and in the list
    expect(step()).toHaveClass('is-done');
    expect(api.get.mock.calls.length).toBe(getsBefore); // nothing that could log the user out ran
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    // The stored endpoint must not carry the secret into the list.
    expect(screen.queryByText('whsec_abc')).not.toBeInTheDocument();
  });

  test('each one-time box says where it goes', async () => {
    mockLists({ endpoints: [] });
    api.post
      .mockResolvedValueOnce({ data: { data: { id: 'ep_n', appId: 'app_111', url: 'https://a.example.com', secret: 'whsec_x' } } })
      .mockResolvedValueOnce({ data: { data: { key: 'postie_k' } } });
    const user = renderSetup();

    await screen.findByText('app_111');
    await user.type(screen.getByLabelText('Endpoint URL'), 'https://a.example.com');
    await user.click(screen.getByRole('button', { name: 'Add endpoint' }));
    expect(await screen.findByText(/to check they came from Postie/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText('Key name'), 'Prod');
    await user.click(screen.getByRole('button', { name: 'Create API key' }));
    expect(await screen.findByText(/uses this to send events to Postie/i)).toBeInTheDocument();
  });

  test('a 422 on edit shows the server message and keeps the old URL', async () => {
    mockLists();
    api.patch.mockRejectedValue({ response: { status: 422, data: { details: [{ msg: 'url points to a private address' }] } } });
    const user = renderSetup();

    await screen.findByText(EP.url);
    await user.click(within(row(EP.url)).getByRole('button', { name: 'Edit' }));
    const input = within(row(EP.url)).getByLabelText('Endpoint URL');
    await user.clear(input);
    await user.type(input, 'http://127.0.0.1/x');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('url points to a private address')).toBeInTheDocument();
    expect(screen.getByText(EP.url)).toBeInTheDocument();
  });

  test('a 403 on edit shows the permission message and turns the page read-only', async () => {
    mockLists();
    api.patch.mockRejectedValue({ response: { status: 403 } });
    const user = renderSetup();

    await screen.findByText(EP.url);
    await user.click(within(row(EP.url)).getByRole('button', { name: 'Edit' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText(/don't have permission/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create application' })).not.toBeInTheDocument();
  });

  describe('Rotate secret', () => {
    const EP2 = { ...EP, id: 'ep_2', url: 'https://other.example.com/hook' };
    const rowButton = (url, name) => within(row(url)).queryByRole('button', { name });

    test('warns that the old secret stops working, and Cancel sends nothing', async () => {
      mockLists();
      const user = renderSetup();

      await screen.findByText(EP.url);
      await user.click(rowButton(EP.url, 'Rotate secret'));
      expect(screen.getByText(/old one stops working immediately/i)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Cancel' }));

      expect(api.post).not.toHaveBeenCalled();
      expect(rowButton(EP.url, 'Rotate secret')).toBeInTheDocument();
    });

    test('shows the new secret once, with every endpoint action locked and no request until Done', async () => {
      mockLists({ endpoints: [EP, EP2] });
      api.post.mockResolvedValue({ data: { data: { ...EP, secret: 'whsec_new' } } });
      const user = renderSetup();

      await screen.findByText(EP.url);
      // Another row left open in edit mode must not be able to send either.
      await user.click(rowButton(EP2.url, 'Edit'));
      await user.click(rowButton(EP.url, 'Rotate secret'));
      const getsBefore = api.get.mock.calls.length;
      await user.click(screen.getByRole('button', { name: 'Yes, rotate' }));

      expect(await screen.findByLabelText('signing secret')).toHaveValue('whsec_new');
      expect(api.post).toHaveBeenCalledWith('/api/dashboard/endpoints/ep_1/rotate-secret');
      expect(screen.getByText(/Signing secret for/)).toHaveTextContent(EP.url);
      for (const name of ['Edit', 'Rotate secret', 'Disable', 'Save', 'Add endpoint']) {
        expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
      }
      expect(api.get.mock.calls.length).toBe(getsBefore);

      await user.click(screen.getByRole('checkbox', { name: /i've saved it/i }));
      await user.click(screen.getByRole('button', { name: 'Done' }));
      expect(screen.queryByLabelText('signing secret')).not.toBeInTheDocument();
      expect(api.get.mock.calls.length).toBe(getsBefore + 1);
    });

    test('is locked while a new API key is on screen', async () => {
      mockLists();
      api.post.mockResolvedValue({ data: { data: { key: 'postie_k' } } });
      const user = renderSetup();

      await screen.findByText(EP.url);
      await user.type(screen.getByLabelText('Key name'), 'Prod');
      await user.click(screen.getByRole('button', { name: 'Create API key' }));

      expect(await screen.findByLabelText('API key')).toHaveValue('postie_k');
      expect(rowButton(EP.url, 'Rotate secret')).not.toBeInTheDocument();
    });

    test('a failed rotate says so and shows no secret', async () => {
      mockLists();
      api.post.mockRejectedValue({ response: { status: 500 } });
      const user = renderSetup();

      await screen.findByText(EP.url);
      await user.click(rowButton(EP.url, 'Rotate secret'));
      await user.click(screen.getByRole('button', { name: 'Yes, rotate' }));

      expect(await screen.findByText(/something went wrong/i)).toBeInTheDocument();
      expect(screen.queryByLabelText('signing secret')).not.toBeInTheDocument();
    });

    test('a member does not see it', async () => {
      mockLists();
      renderSetup('member');
      await screen.findByText(EP.url);
      expect(rowButton(EP.url, 'Rotate secret')).not.toBeInTheDocument();
    });
  });

  test('an organisation with no applications is told to create one first', async () => {
    mockLists({ apps: [], endpoints: [] });
    renderSetup();

    expect(await screen.findByText('Create an application first.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send test event' })).toBeDisabled();
  });
});
