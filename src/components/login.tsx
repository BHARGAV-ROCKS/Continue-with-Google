import { useGoogleLogin } from '@react-oauth/google';
import { useState } from 'react';

type User = { name: string; email: string; picture?: string };
type Props = { setUser: (u: User) => void };

type Mode = 'choice' | 'auth-landing' | 'auth-setup' | 'auth-code';

export default function Login({ setUser }: Props) {
  const [mode, setMode] = useState<Mode>('choice');
  const [email, setEmail] = useState<string>('');
  const [code, setCode] = useState<string>('');
  const [qrUrl, setQrUrl] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [googleUser, setGoogleUser] = useState<User | null>(null);

  const googleLogin = useGoogleLogin({
    onSuccess: async (tokenResponse) => {
      try {
        setError('');
        const userInfoResponse = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: { Authorization: `Bearer ${tokenResponse.access_token}` },
        });
        const userData: User = await userInfoResponse.json();
        setGoogleUser(userData);
        setEmail(userData.email);
        // Normal Google login: set session and redirect, no TOTP here
        setUser(userData);
        fetch('http://localhost:5000/api/users', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: userData.name, email: userData.email }),
        }).catch(() => {});
        window.location.href = '/';
      } catch {
        setError('Google sign-in failed');
      }
    },
    onError: () => setError('Google sign-in failed'),
  });

  async function verifyWithCode(targetEmail: string, targetUser: User | null) {
    setLoading(true);
    setError('');
    try {
      const normalized = (code || '').replace(/\D/g, '').slice(0, 6);
      if (normalized.length < 6) {
        setError('Enter 6 digits');
        return;
      }
      const payload: { code: string; email?: string } = { code: normalized };
      if (targetEmail) payload.email = targetEmail;

      const res = await fetch('http://localhost:5000/auth/user-totp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.ok) {
        const acceptedUser: User =
          targetUser || { name: 'Authenticated User', email: 'auth@local' };
        setUser(acceptedUser);
        // Save to backend users collection (best-effort)
        fetch('http://localhost:5000/api/users', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: acceptedUser.name, email: acceptedUser.email }),
        }).catch(() => {});
        window.location.href = '/';
      } else {
        setError(json.error || 'Invalid code');
      }
    } catch {
      setError('Network error');
    } finally {
      setLoading(false);
    }
  }

  async function startSetup(targetEmail: string) {
    setLoading(true);
    setError('');
    try {
      const url = targetEmail
        ? `http://localhost:5000/user/totp/setup?email=${encodeURIComponent(targetEmail)}`
        : `http://localhost:5000/user/totp/setup`;
      const res = await fetch(url);
      if (!res.ok) {
        setError(await res.text());
        return;
      }
      const json = await res.json();
      const uri: string = json.otpauth_uri;
      setQrUrl(`https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=${encodeURIComponent(uri)}`);
      setMode('auth-setup');
    } catch {
      setError('Network error');
    } finally {
      setLoading(false);
    }
  }

  function renderChoice() {
    return (
      <div style={{ maxWidth: 420, margin: '40px auto' }}>
        <h2>Sign in</h2>
        {error && <p style={{ color: 'red' }}>{error}</p>}
        <div style={{ display: 'flex', gap: 12, flexDirection: 'column' }}>
          <button onClick={() => googleLogin()} disabled={loading}>Sign in with Google</button>
          <button onClick={() => setMode('auth-landing')} disabled={loading}>Sign in with Authenticator</button>
        </div>
      </div>
    );
  }

  function renderAuthLanding() {
    return (
      <div style={{ maxWidth: 420, margin: '40px auto' }}>
        <h2>Authenticator</h2>
        {error && <p style={{ color: 'red' }}>{error}</p>}
        <div style={{ display: 'flex', gap: 12 }}>
          <button onClick={() => startSetup(email)} disabled={loading}>Set up Authenticator</button>
          <button onClick={() => setMode('auth-code')}>Sign in with Code</button>
        </div>
        <div style={{ marginTop: 12 }}>
          <button onClick={() => setMode('choice')}>Back</button>
        </div>
      </div>
    );
  }

  function renderSetup() {
  return (
      <div style={{ maxWidth: 420, margin: '40px auto', textAlign: 'center' }}>
        <h2>Scan QR in Google Authenticator</h2>
        {error && <p style={{ color: 'red' }}>{error}</p>}
        {qrUrl ? (
          <img src={qrUrl} alt="TOTP QR" width={220} height={220} style={{ marginBottom: 12 }} />
        ) : (
          <p>Loading QR…</p>
        )}
    <div>
          <button onClick={() => setMode('auth-code')}>I scanned it</button>
        </div>
        <div style={{ marginTop: 12 }}>
          <button onClick={() => setMode('auth-landing')}>Back</button>
        </div>
      </div>
    );
  }

  function renderCodeEntry(withGoogleUser: boolean) {
    const targetEmail = withGoogleUser ? (googleUser?.email || email) : '';
    return (
      <div style={{ maxWidth: 420, margin: '40px auto' }}>
        <h2>Enter 6-digit code</h2>
        {error && <p style={{ color: 'red' }}>{error}</p>}
        <label>Authenticator Code</label>
        <input
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
          placeholder="123456"
          inputMode="numeric"
          pattern="[0-9]{6}"
          style={{ width: '100%', padding: 8, marginBottom: 12, letterSpacing: 4 }}
        />
        <div style={{ display: 'flex', gap: 12 }}>
          <button onClick={() => verifyWithCode(targetEmail, withGoogleUser ? (googleUser as User) : null)} disabled={loading || !code}>Verify & Sign in</button>
          <button onClick={() => setMode(withGoogleUser ? 'choice' : 'auth-landing')}>Back</button>
        </div>
    </div>
  );
  }

  if (mode === 'choice') return renderChoice();
  if (mode === 'auth-landing') return renderAuthLanding();
  if (mode === 'auth-setup') return renderSetup();
  if (mode === 'auth-code') return renderCodeEntry(false);

  return renderChoice();
}