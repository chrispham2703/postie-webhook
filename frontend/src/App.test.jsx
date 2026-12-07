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
const landingHeading = () => screen.findByRole('heading', { level: 1, name: /Webhooks that arrive/ });

describe('App routing', () => {
  beforeEach(() => {
    mockDashboardApi();
  });

  afterEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  test('logged out at / shows the landing page, not a login form', async () => {
    renderAt('/');
    expect(await landingHeading()).toBeInTheDocument();
    expect(currentPath()).toBe('/');
    expect(screen.queryByPlaceholderText('Password')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Log out' })).not.toBeInTheDocument();
  });

  // One "Start free" in the nav, one in the hero.
  test.each([0, 1])('landing "Start free" #%i opens Register', async (index) => {
    const user = userEvent.setup();
    renderAt('/');

    await landingHeading();
    await user.click(screen.getAllByRole('link', { name: 'Start free' })[index]);

    expect(await screen.findByRole('heading', { name: 'Create your account' })).toBeInTheDocument();
    expect(currentPath()).toBe('/register');
  });

  test('landing shows use cases, why Postie and the FAQ', async () => {
    const { container } = renderAt('/');
    await landingHeading();

    expect(screen.getByRole('heading', { name: 'Use cases' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Why Postie' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Frequently asked questions' })).toBeInTheDocument();
    expect(container.querySelector('#faq')).not.toBeNull();
  });

  test('a FAQ question opens on click and closes on a second click', async () => {
    const user = userEvent.setup();
    renderAt('/');
    await landingHeading();

    const question = screen.getByText('Is it free?');
    const details = question.closest('details');
    expect(details).not.toHaveAttribute('open');

    await user.click(question);
    expect(details).toHaveAttribute('open');

    await user.click(question);
    expect(details).not.toHaveAttribute('open');
  });

  // QA-1: the n8n side is built by the user; the card must not read like a Postie feature.
  test('the n8n use case says the workflow is the user\'s own', async () => {
    renderAt('/');
    await landingHeading();

    expect(screen.getByRole('heading', { name: /Your own n8n workflow/ })).toBeInTheDocument();
    expect(screen.getByText(/a workflow you build in n8n/)).toBeInTheDocument();
  });

  // QA-4: the limiter keys on the IP (src/routes/events.js), so the copy must say so.
  test('the FAQ says the rate limit is per IP address', async () => {
    renderAt('/');
    await landingHeading();

    expect(screen.getByText(/100 events a minute from each IP address/)).toBeInTheDocument();
  });

  // The LICENSE file (MIT) is in the repo, so the claim is true; it must name the licence and link the repo.
  test('the FAQ says Postie is open source under MIT and links the repo', async () => {
    const { container } = renderAt('/');
    await landingHeading();

    const item = [...container.querySelectorAll('#faq details')].find((d) => /open source/i.test(d.textContent));
    expect(item).toBeTruthy();
    expect(item.textContent).toMatch(/MIT licence/);
    expect(item.querySelector('a')).toHaveAttribute('href', 'https://github.com/chrispham2703/postie-webhook');
  });

  // A page nobody can find fails the stranger test: the Quickstart is linked from the top bar and the footer.
  test('the landing links to the Quickstart from the nav and the footer', async () => {
    const { container } = renderAt('/');
    await landingHeading();

    const href = 'https://github.com/chrispham2703/postie-webhook/blob/main/docs/QUICKSTART.md';
    expect(container.querySelector('.landing-nav-links a[href="' + href + '"]')).toBeTruthy();
    expect(container.querySelector('.landing-footer a[href="' + href + '"]')).toBeTruthy();
  });

  // The video plays on the page; a link to the raw file would only download it.
  test('the explainer button jumps to a video that plays on the page', async () => {
    const { container } = renderAt('/');
    await landingHeading();

    expect(screen.getByRole('link', { name: 'Watch the 2-min explainer' })).toHaveAttribute('href', '#explainer');
    const video = container.querySelector('#explainer video');
    expect(video).toHaveAttribute('src', '/postie-explainer.mp4');
    expect(video).toHaveAttribute('controls');
    expect(video).toHaveAttribute('preload', 'none');
  });

  test('landing "Log in" opens the login form', async () => {
    const user = userEvent.setup();
    renderAt('/');

    await landingHeading();
    await user.click(screen.getByRole('link', { name: 'Log in' }));

    expect(await loginHeading()).toBeInTheDocument();
    expect(currentPath()).toBe('/login');
  });

  test('logged out at /app is sent to the login form', async () => {
    renderAt('/app');
    expect(await loginHeading()).toBeInTheDocument();
    expect(currentPath()).toBe('/login');
    expect(api.get).not.toHaveBeenCalled();
  });

  test('logged out on an unknown path ends on the landing page', async () => {
    renderAt('/no-such-page');
    expect(await landingHeading()).toBeInTheDocument();
    expect(currentPath()).toBe('/');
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
