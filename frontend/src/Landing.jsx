import { Link } from 'react-router-dom';
import logo from './assets/postie-logo.svg';
import logoDark from './assets/postie-logo-dark.svg';

// Copy from the launch brief §5. Every claim here is checked against the code
// in docs/LANDING_PAGE.md §2; change the code, change this page.
const GITHUB_URL = 'https://github.com/chrispham2703/postie-webhook';

const CURL = `curl -X POST https://api.postiehooks.dev/api/events \\
  -H "Authorization: Bearer postie_..." \\
  -H "Content-Type: application/json" \\
  -d '{"appId": "<app id>", "eventType": "order.paid", "payload": {"orderId": 123}}'`;

const STEPS = [
  {
    title: 'Add an endpoint',
    text: 'The URL that should receive your webhooks. You get a signing secret.',
  },
  {
    title: 'Send one request',
    text: (
      <>
        <code>POST /api/events</code> from your server.
      </>
    ),
  },
  {
    title: 'Postie handles the rest',
    text: 'Delivery, retries, pausing broken endpoints, and a timeline of every attempt.',
  },
];

const FEATURES = [
  {
    title: 'Retries with backoff',
    text: '7 attempts over about 31 hours, then marked failed so you can see it, not lost silently.',
  },
  {
    title: 'Circuit breaker',
    text: '5 failures in 60 seconds pauses an endpoint for 5 minutes, then one probe decides if it reopens. Your receiver gets breathing room.',
  },
  {
    title: 'Signed requests',
    text: (
      <>
        Every webhook carries <code>X-Postie-Signature</code> with a timestamp, so receivers can
        reject fakes and replays.
      </>
    ),
  },
  {
    title: 'No duplicate events on retry',
    text: (
      <>
        Send a <code>messageId</code> and a repeated request returns the original event.
      </>
    ),
  },
  {
    title: 'Blocks internal URLs',
    text: 'Endpoints pointing at localhost, private networks or cloud metadata are refused (SSRF protection).',
  },
  {
    title: 'See everything',
    text: 'A dashboard with every event, every attempt, and a "Send test event" button.',
  },
];

function ExternalLink({ href, children, className }) {
  return (
    <a href={href} className={className} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

function Landing() {
  return (
    <div className="landing">
      <header className="landing-nav">
        <Link to="/" className="landing-brand">
          <picture>
            <source srcSet={logoDark} media="(prefers-color-scheme: dark)" />
            <img src={logo} alt="Postie" className="landing-logo" />
          </picture>
          <span className="landing-badge">Beta</span>
        </Link>
        <nav className="landing-nav-links">
          <ExternalLink href={GITHUB_URL} className="landing-nav-optional">
            GitHub
          </ExternalLink>
          <Link to="/login">Log in</Link>
          <Link to="/register" className="landing-btn landing-btn-primary">
            Start free
          </Link>
        </nav>
      </header>

      <main>
        <section className="landing-hero">
          <h1>Webhooks that arrive — even when the other side is down.</h1>
          <p className="landing-sub">
            Send an event once. Postie signs it, delivers it, retries for hours if the receiver is
            down, and shows you every attempt.
          </p>
          <ul className="landing-specs">
            <li>
              <strong>7 attempts over ~31 hours</strong> (30s → 2m → 10m → 1h → 6h → 24h)
            </li>
            <li>HMAC-SHA256 signed</li>
            <li>Circuit breaker on failing endpoints</li>
          </ul>
          <div className="landing-cta">
            <Link to="/register" className="landing-btn landing-btn-primary">
              Start free
            </Link>
            <a href="#explainer" className="landing-btn landing-btn-secondary">
              Watch the 2-min explainer
            </a>
          </div>
        </section>

        <section className="landing-section" id="explainer" aria-labelledby="explainer-title">
          <h2 id="explainer-title">Postie in 2½ minutes</h2>
          {/* Served by the frontend itself: GitHub's file page only offers a download.
              preload="none" so the 12 MB file loads only when someone presses play. */}
          <video
            className="landing-video"
            src="/postie-explainer.mp4"
            poster="/postie-explainer-poster.jpg"
            controls
            preload="none"
            playsInline
          >
            <a href="/postie-explainer.mp4">Download the explainer video</a>
          </video>
        </section>

        <section className="landing-section" aria-labelledby="how-it-works">
          <h2 id="how-it-works">How it works</h2>
          <ol className="landing-steps">
            {STEPS.map((step) => (
              <li key={step.title}>
                <h3>{step.title}</h3>
                <p>{step.text}</p>
              </li>
            ))}
          </ol>
          <pre className="landing-code">
            <code>{CURL}</code>
          </pre>
        </section>

        <section className="landing-section" aria-labelledby="features">
          <h2 id="features">Features</h2>
          <ul className="landing-features">
            {FEATURES.map((feature) => (
              <li key={feature.title}>
                <h3>{feature.title}</h3>
                <p>{feature.text}</p>
              </li>
            ))}
          </ul>
        </section>
      </main>

      <footer className="landing-footer">
        <span>Built by Christopher Pham in Brisbane</span>
        <ExternalLink href={GITHUB_URL}>GitHub</ExternalLink>
        <a href="#explainer">Explainer video</a>
      </footer>
    </div>
  );
}

export default Landing;
