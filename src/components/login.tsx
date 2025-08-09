import { useGoogleLogin } from '@react-oauth/google';

type User = { name: string; email: string; picture?: string };
type Props = { setUser: (u: User) => void };

const Login = ({ setUser }: Props) => {
  const login = useGoogleLogin({
    onSuccess: async (tokenResponse) => {
      const userInfoResponse = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: {
          Authorization: `Bearer ${tokenResponse.access_token}`,
        },
      });
      const userData = await userInfoResponse.json();
      // Check if user has TOTP setup
      let hasTotp = false;
      try {
        const statusRes = await fetch(`http://localhost:5000/user/totp/status?email=${encodeURIComponent(userData.email)}`);
        if (statusRes.ok) {
          const statusJson = await statusRes.json();
          hasTotp = !!statusJson.has_totp;
        }
      } catch {
        // If status fails (e.g., 404/backend not restarted), attempt setup below
      }

      if (!hasTotp) {
        // First-time setup: fetch otpauth URI and show it for scanning in-page
        const setupRes = await fetch(`http://localhost:5000/user/totp/setup?email=${encodeURIComponent(userData.email)}`);
        if (!setupRes.ok) {
          const err = await setupRes.text();
          alert('Failed to initialize TOTP: ' + err);
          return;
        }
        const setupJson = await setupRes.json();
        const uri = setupJson.otpauth_uri as string;
        const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=${encodeURIComponent(uri)}`;

        // Simple overlay to show QR
        await showQrOverlayAndWait(qrUrl);
      }

      // Prompt for code (either after setup or for regular sign-in)
      const code = window.prompt('Enter the 6-digit code from Google Authenticator:');
      if (!code) { alert('Code required.'); return; }

      const verifyRes2 = await fetch('http://localhost:5000/auth/user-totp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: userData.email, code }),
      });
      let verifyOk = false;
      try {
        const verifyJson2 = await verifyRes2.json();
        verifyOk = !!(verifyRes2.ok && verifyJson2.ok);
      } catch {
        verifyOk = false;
      }
      if (!verifyOk) {
        alert('Invalid code');
        return;
      }

      // Success: accept login and redirect to home
      setUser(userData);
      window.location.href = '/';

      // Send user data to the backend
      await fetch('http://localhost:5000/api/users', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: userData.name,
          email: userData.email,
        }),
      });
    },
    onError: (error) => {
      console.error('Login Failed:', error);
    },
  });

  return (
    <div>
      <h1>Login</h1>
      <button onClick={() => login()}>Sign in with Google</button>
    </div>
  );
};

export default Login;

// Minimal QR overlay helper (no external libs)
function showQrOverlayAndWait(qrUrl: string): Promise<void> {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.style.position = 'fixed';
    overlay.style.inset = '0';
    overlay.style.background = 'rgba(0,0,0,0.6)';
    overlay.style.display = 'flex';
    overlay.style.alignItems = 'center';
    overlay.style.justifyContent = 'center';
    overlay.style.zIndex = '9999';

    const box = document.createElement('div');
    box.style.background = '#fff';
    box.style.padding = '16px';
    box.style.borderRadius = '8px';
    box.style.textAlign = 'center';
    box.style.maxWidth = '320px';

    const title = document.createElement('div');
    title.textContent = 'Scan this QR in Google Authenticator';
    title.style.marginBottom = '12px';
    title.style.fontWeight = '600';

    const img = document.createElement('img');
    img.src = qrUrl;
    img.alt = 'TOTP QR';
    img.style.width = '220px';
    img.style.height = '220px';
    img.style.display = 'block';
    img.style.margin = '0 auto 12px auto';

    const btn = document.createElement('button');
    btn.textContent = 'I scanned it';
    btn.onclick = () => {
      document.body.removeChild(overlay);
      resolve();
    };

    box.appendChild(title);
    box.appendChild(img);
    box.appendChild(btn);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
  });
}