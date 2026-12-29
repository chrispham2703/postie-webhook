import { useEffect, useState } from 'react';
import api from './api';
import { canWrite } from './auth';
import { StatusBadge } from './EventList';

function ReplayButton({ eventId, deliveryId, onReplayed }) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);

  async function handleReplay() {
    setSending(true);
    setError(null);
    try {
      const res = await api.post(`/api/dashboard/events/${eventId}/deliveries/${deliveryId}/replay`);
      onReplayed(res.data.data);
    } catch (err) {
      setError(err.response?.data?.error?.message ?? "Couldn't replay this delivery — try again");
      setSending(false);
    }
  }

  return (
    <div className="setup-row">
      <button className="btn-secondary btn-small" onClick={handleReplay} disabled={sending}>
        {sending ? 'Replaying...' : 'Replay'}
      </button>
      {error && <p className="form-error">{error}</p>}
    </div>
  );
}

function EventDetail({ eventId, role, onBack, onLogout }) {
  const [event, setEvent] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [replayedIds, setReplayedIds] = useState([]);

  function handleReplayed(updated) {
    setEvent((current) => ({
      ...current,
      deliveries: current.deliveries.map((d) => (d.id === updated.id ? { ...d, ...updated } : d)),
    }));
    setReplayedIds((ids) => [...ids, updated.id]);
  }

  useEffect(() => {
    let cancelled = false;

    async function fetchEvent() {
      setLoading(true);
      setError(null);
      try {
        const res = await api.get(`/api/dashboard/events/${eventId}`);
        if (!cancelled) {
          setEvent(res.data.data);
        }
      } catch (err) {
        if (!cancelled) {
          setError(true);
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    fetchEvent();
    return () => {
      cancelled = true;
    };
  }, [eventId]);

  return (
    <div className="dashboard-page">
      <div className="dashboard-header">
        <h1>Event detail</h1>
        <div>
          <button className="btn-secondary" onClick={onBack}>
            Back
          </button>
          <button className="btn-secondary" onClick={onLogout}>
            Log out
          </button>
        </div>
      </div>

      {loading && <p className="dashboard-status">Loading event...</p>}
      {error && <p className="dashboard-status">Couldn't load event — try again</p>}

      {event && (
        <>
          <div className="detail-section">
            <h2>{event.eventType}</h2>
            <p>Created {new Date(event.createdAt).toLocaleString()}</p>
          </div>

          <div className="detail-section">
            <h2>Payload</h2>
            <pre className="payload-block">{JSON.stringify(event.payload, null, 2)}</pre>
          </div>

          {(event.deliveries ?? []).map((delivery) => (
            <div className="detail-section" key={delivery.id}>
              <h2>
                Delivery to {delivery.endpoint?.url ?? '—'} <StatusBadge status={delivery.status} />
              </h2>
              <ul className="attempt-timeline">
                {(delivery.attempts ?? []).map((attempt) => (
                  <li key={attempt.id}>
                    <span>#{attempt.attemptNum}</span>
                    <span>{attempt.statusCode}</span>
                    <span>{attempt.durationMs}ms</span>
                    <span>{new Date(attempt.createdAt).toLocaleString()}</span>
                  </li>
                ))}
                {(delivery.attempts ?? []).length === 0 && <li>No attempts yet</li>}
              </ul>
              {delivery.status === 'failed_permanent' && canWrite(role) && (
                <ReplayButton eventId={event.id} deliveryId={delivery.id} onReplayed={handleReplayed} />
              )}
              {replayedIds.includes(delivery.id) && (
                <p className="setup-hint">Queued again. Go back and reopen this event to see the new attempts.</p>
              )}
            </div>
          ))}
        </>
      )}
    </div>
  );
}

export default EventDetail;
