import { useState } from 'react';
import { post } from '../api.js';

export default function SignIn({ onSignedIn }) {
  const [mode, setMode] = useState('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post(mode === 'login' ? '/login' : '/register', { username, password });
      onSignedIn();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  return (
    <div className="content">
      <form className="card" style={{ maxWidth: 380, margin: '40px auto' }} onSubmit={submit}>
        <h2>{mode === 'login' ? 'Sign in' : 'Make an account'}</h2>
        <div className="form">
          <label className="field"><span className="label">Username</span><input autoFocus value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" /></label>
          <label className="field"><span className="label">Password</span><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} /></label>
          {error && <div className="error-text">{error}</div>}
          <div className="row">
            <button className="btn primary" disabled={busy}>{mode === 'login' ? 'Sign in' : 'Make account'}</button>
            <button type="button" className="btn" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(null); }}>
              {mode === 'login' ? 'New here? Make an account' : 'I have an account'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
