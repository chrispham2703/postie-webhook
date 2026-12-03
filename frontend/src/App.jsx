import { useEffect, useState } from 'react';
import { Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import Login from './Login';
import Register from './Register';
import EventList from './EventList';
import EventDetail from './EventDetail';
import Setup from './Setup';
import api, { setToken } from './api';
import { getRole } from './auth';
import './App.css';

// Public pages have URLs; inside /app the dashboard still switches screens in
// state, so the show-once secrets never get a URL of their own
// (docs/LANDING_PAGE.md §5.1).
function App() {
  const navigate = useNavigate();
  const [token, setTokenState] = useState(() => {
    const stored = localStorage.getItem('postie_token');
    if (stored) setToken(stored);
    return stored;
  });

  function handleAuth(newToken) {
    localStorage.setItem('postie_token', newToken);
    setToken(newToken);
    setTokenState(newToken);
    navigate('/app', { replace: true });
  }

  function handleLogout() {
    localStorage.removeItem('postie_token');
    setToken(null);
    setTokenState(null);
    navigate('/login', { replace: true });
  }

  const toDashboard = <Navigate to="/app" replace />;

  return (
    <Routes>
      {/* PR (b) puts the landing page here. */}
      <Route path="/" element={token ? toDashboard : <Navigate to="/login" replace />} />
      <Route path="/login" element={token ? toDashboard : <Login onLogin={handleAuth} />} />
      <Route path="/register" element={token ? toDashboard : <Register onRegister={handleAuth} />} />
      <Route
        path="/app"
        element={token ? <Dashboard token={token} onLogout={handleLogout} /> : <Navigate to="/login" replace />}
      />
      <Route path="*" element={<Navigate to={token ? '/app' : '/'} replace />} />
    </Routes>
  );
}

function Dashboard({ token, onLogout }) {
  const [selectedEventId, setSelectedEventId] = useState(null);
  const [page, setPage] = useState(null);

  // Landing rule: an org with no applications yet opens on Setup, everyone
  // else on Events.
  useEffect(() => {
    if (page) return;
    let cancelled = false;
    api
      .get('/api/dashboard/applications')
      .then((res) => {
        if (!cancelled) setPage(res.data.data.length === 0 ? 'setup' : 'events');
      })
      .catch(() => {
        if (!cancelled) setPage('events');
      });
    return () => {
      cancelled = true;
    };
  }, [page]);

  if (!page) {
    return <p className="dashboard-status">Loading...</p>;
  }

  if (page === 'setup') {
    return <Setup role={getRole(token)} onOpenEvents={() => setPage('events')} onLogout={onLogout} />;
  }

  if (selectedEventId) {
    return (
      <EventDetail
        eventId={selectedEventId}
        onBack={() => setSelectedEventId(null)}
        onLogout={onLogout}
      />
    );
  }

  return (
    <EventList
      onLogout={onLogout}
      onSelectEvent={setSelectedEventId}
      onOpenSetup={() => setPage('setup')}
    />
  );
}

export default App;
