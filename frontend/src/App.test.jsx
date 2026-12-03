import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import api from './api';
import App from './App';

vi.mock('./api', () => ({ default: { get: vi.fn(), post: vi.fn() }, setToken: vi.fn() }));

// Shows the current path, so tests can check the redirect changed the URL
// and not only what's on screen.
function LocationDisplay() {
  return <div data-testid="location">{useLocation().pathname}</div>;
}

function renderAt(path, { loggedIn = false } = {}) {
  if (loggedIn) localStorage.setItem('postie_token', 'test.token.value');
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <LocationDisplay />
    </MemoryRouter>
  );
}

const currentPath = () => screen.getByTestId('location').textContent;

// An org that already has an application, so the dashboard opens on Events.
function mockDashboardApi() {
  api.get.mockImplementation((url) =>
    Promise.resolve(
      url === '/api/dashboard/applications'
        ? { data: { data: [{ id: 'app_1', name: 'Shop' }] } }
        : { data: { data: [], meta: { nextCursor: null, hasMore: false } } }
    )
  );
}

const loginHeading = () => screen.findByRole('heading', { name: 'Postie Dashboard' });
const dashboard = () => screen.findByRole('button', { name: 'Log out' });

describe('App routing', () => {
  beforeEach(() => {
    mockDashboardApi();
  });

  afterEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  test('logged out at / shows the login form', async () => {
    renderAt('/');
    expect(await loginHeading()).toBeInTheDocument();
    expect(currentPath()).toBe('/login');
    expect(screen.queryByRole('button', { name: 'Log out' })).not.toBeInTheDocument();
  });

  test('logged out at /app is sent to the login form', async () => {
    renderAt('/app');
    expect(await loginHeading()).toBeInTheDocument();
    expect(currentPath()).toBe('/login');
    expect(api.get).not.toHaveBeenCalled();
  });

  test('logged out on an unknown path ends on the login form', async () => {
    renderAt('/no-such-page');
    expect(await loginHeading()).toBeInTheDocument();
    expect(currentPath()).toBe('/login');
  });

  test.each(['/', '/login', '/register', '/no-such-page'])(
    'logged in at %s goes straight to the dashboard',
    async (path) => {
      renderAt(path, { loggedIn: true });
      expect(await dashboard()).toBeInTheDocument();
      expect(currentPath()).toBe('/app');
      expect(screen.queryByRole('heading', { name: 'Postie Dashboard' })).not.toBeInTheDocument();
    }
  );

  test('logging in opens the dashboard and stores the token', async () => {
    api.post.mockResolvedValue({ data: { data: { token: 'new.login.token' } } });
    const user = userEvent.setup();
    renderAt('/login');

    await user.type(await screen.findByPlaceholderText('Email'), 'a@example.com');
    await user.type(screen.getByPlaceholderText('Password'), 'password123');
    await user.click(screen.getByRole('button', { name: 'Log in' }));

    expect(await dashboard()).toBeInTheDocument();
    expect(currentPath()).toBe('/app');
    expect(localStorage.getItem('postie_token')).toBe('new.login.token');
  });

  test('signing up opens the dashboard', async () => {
    api.post.mockResolvedValue({ data: { data: { token: 'new.signup.token' } } });
    const user = userEvent.setup();
    renderAt('/register');

    await user.type(await screen.findByPlaceholderText('Organization name'), 'Acme');
    await user.type(screen.getByPlaceholderText('Email'), 'a@example.com');
    await user.type(screen.getByPlaceholderText('Password'), 'password123');
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    expect(await dashboard()).toBeInTheDocument();
    expect(currentPath()).toBe('/app');
    expect(localStorage.getItem('postie_token')).toBe('new.signup.token');
  });

  test('the Register and Log in links go to each other', async () => {
    const user = userEvent.setup();
    renderAt('/login');

    await user.click(await screen.findByRole('link', { name: 'Register' }));
    expect(await screen.findByRole('heading', { name: 'Create your account' })).toBeInTheDocument();
    expect(currentPath()).toBe('/register');

    await user.click(screen.getByRole('link', { name: 'Log in' }));
    expect(await loginHeading()).toBeInTheDocument();
    expect(currentPath()).toBe('/login');
  });

  test('logging out returns to the login form and clears the token', async () => {
    const user = userEvent.setup();
    renderAt('/app', { loggedIn: true });

    await user.click(await dashboard());

    expect(await loginHeading()).toBeInTheDocument();
    expect(currentPath()).toBe('/login');
    expect(localStorage.getItem('postie_token')).toBeNull();
  });
});
