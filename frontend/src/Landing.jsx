import { Link } from 'react-router-dom';
import logo from './assets/postie-logo.svg';
import logoDark from './assets/postie-logo-dark.svg';

// Copy from the launch brief §5. Every claim here is checked against the code
// in docs/LANDING_PAGE.md §2; change the code, change this page.
const GITHUB_URL = 'https://github.com/chrispham2703/postie-webhook';
const VERIFY_GUIDE_URL = `${GITHUB_URL}/blob/main/docs/VERIFYING_WEBHOOKS.md`;
const QUICKSTART_URL = `${GITHUB_URL}/blob/main/docs/QUICKSTART.md`;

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

// Each claim checked against the code in docs/LANDING_FAQ_USECASES.md §2.
const USE_CASES = [
  {
    title: 'Your own n8n workflow: events to Slack, email or Telegram',
    text: 'Postie delivers each event, signed, to a workflow you build in n8n. Your workflow decides what happens next. Example: for a new booking, AI drafts a confirmation for the customer, the owner approves it on Telegram, and only then does it go out. Fake events are dropped.',
  },
  {
    title: 'Tell every service an order was paid',
    text: 'Send one order.paid event. Postie delivers it to each endpoint, like accounting, the warehouse and email, each with its own retries.',
  },
  {
    title: 'Keep events through your own downtime',
    text: 'Deploying or restarting the receiver? Events wait on the retry ladder instead of getting lost.',
  },
];

const WHY = [
  {
    title: 'You see every attempt',
    text: 'Status code, how long it took and when, for each try, in the dashboard.',
  },
  {
    title: 'Nothing lost quietly',
    text: 'Every event is saved before it is sent. A failed delivery ends up marked failed in your dashboard, never silently dropped.',
  },
  {
    title: 'Every line is explained',
    text: 'The design doc for each feature is in the repo, including the bugs found and how they were fixed.',
  },
];

// "What data do you store?" waits for F4 (data deletion, privacy page).
const FAQ = [
  {
    q: 'Is it free?',
    a: 'Yes. No card needed. Up to 100 events a minute from each IP address.',
  },
  {
    q: 'What if my endpoint is down?',
    a: 'Postie retries on the ladder above for about 31 hours. If an endpoint keeps failing, the circuit breaker pauses it, then tests it before sending again.',
  },
  {
    q: 'Can a webhook arrive twice?',
    a: (
      <>
        Yes, rarely: delivery is at-least-once (a crash mid-send can repeat it). Use the{' '}
        <code>X-Postie-Event-Id</code> header to ignore duplicates.
      </>
    ),
  },
  {
    q: 'How do I know a webhook really came from Postie?',
    a: (
      <>
        Check the <code>X-Postie-Signature</code> header with your endpoint's secret.{' '}
        <ExternalLink href={VERIFY_GUIDE_URL}>Guide →</ExternalLink>
      </>
    ),
  },
  {
    q: 'What does my endpoint need to return?',
    a: 'Any 2xx status within 5 seconds. Anything else, a timeout or a redirect counts as a failure and goes on the retry ladder.',
  },
  {
    q: 'What if Postie itself restarts?',
    a: 'Every event is saved to the database before it is queued. If one never goes out, a recovery scan picks it up again after about 5 minutes, so it arrives late instead of never.',
  },
  {
    q: 'Is it open source?',
    a: (
      <>
        Yes, under the MIT licence. The code, the design docs and the licence are on{' '}
        <ExternalLink href={GITHUB_URL}>GitHub →</ExternalLink>
      </>
    ),
  },
  {
    q: 'Can an endpoint get only some events?',
    a: (
      <>
        Yes. Give it a list of event types in <code>filterTypes</code> and it only receives those.
        An empty list means every event.
      </>
    ),
  },
  {
    q: 'How do I stop sending to an endpoint?',
    a: (
      <>
        Disable it with <code>PATCH /api/endpoints/:id</code> and{' '}
        <code>{'{"disabled": true}'}</code>. Anything still waiting is cancelled; past deliveries
        stay in your history.
      </>
    ),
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
        </Link>
        <nav className="landing-nav-links">
          <ExternalLink href={QUICKSTART_URL} className="landing-nav-optional">
            Quickstart
          </ExternalLink>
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

        <section className="landing-section" aria-labelledby="use-cases">
          <h2 id="use-cases">Use cases</h2>
          <ul className="landing-features">
            {USE_CASES.map((item) => (
              <li key={item.title}>
                <h3>{item.title}</h3>
                <p>{item.text}</p>
              </li>
            ))}
          </ul>
          <a href="/postie-n8n-flow.png" className="landing-diagram">
            <img
              src="/postie-n8n-flow.png"
              alt="Postie signs and sends a booking event to the owner's n8n workflow, which checks the signature, has AI draft a confirmation, and asks the owner to approve it before it reaches the customer"
              loading="lazy"
            />
          </a>
          <p className="landing-note">
            <ExternalLink href={VERIFY_GUIDE_URL}>Verification code for n8n and other receivers →</ExternalLink>
          </p>
        </section>

        <section className="landing-section" aria-labelledby="why-postie">
          <h2 id="why-postie">Why Postie</h2>
          <ul className="landing-features">
            {WHY.map((item) => (
              <li key={item.title}>
                <h3>{item.title}</h3>
                <p>{item.text}</p>
              </li>
            ))}
          </ul>
        </section>

        <section className="landing-section" id="faq" aria-labelledby="faq-title">
          <h2 id="faq-title">Frequently asked questions</h2>
          <div className="landing-faq">
            {FAQ.map((item) => (
              <details key={item.q}>
                <summary>{item.q}</summary>
                <p>{item.a}</p>
              </details>
            ))}
          </div>
        </section>
      </main>

      <footer className="landing-footer">
        <span>Built by Christopher Pham in Brisbane</span>
        <ExternalLink href={QUICKSTART_URL}>Quickstart</ExternalLink>
        <ExternalLink href={GITHUB_URL}>GitHub</ExternalLink>
        <a href="#explainer">Explainer video</a>
      </footer>
    </div>
  );
}

export default Landing;
