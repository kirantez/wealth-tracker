const Auth = (() => {
  const key = () => `wealthTracker.googleSession.${APP_CONFIG.CLIENT_ID}`;
  let pending = null;

  function session() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(key()));
      return saved?.token && saved.expiresAt > Date.now() + 60_000
        ? saved
        : null;
    } catch {
      return null;
    }
  }

  // Kept for pages that already call Auth.init() when Google loads.
  function init(onReady) {
    onReady?.();
  }

  function getToken(interactive = true) {
    const saved = session();
    if (saved) return Promise.resolve(saved.token);

    if (!interactive) {
      return Promise.reject(new Error('Session expired. Click Sign in to reconnect.'));
    }
    if (pending) return pending;
    if (!window.google?.accounts?.oauth2) {
      return Promise.reject(new Error('Google sign-in is still loading. Try again in a moment.'));
    }

    const request = new Promise((resolve, reject) => {
      const client = google.accounts.oauth2.initTokenClient({
        client_id: APP_CONFIG.CLIENT_ID,
        scope: APP_CONFIG.SCOPES,
        callback: response => {
          if (response.error || !response.access_token) {
            reject(new Error(response.error_description || response.error || 'No access token returned.'));
            return;
          }
          try {
            sessionStorage.setItem(key(), JSON.stringify({
              token: response.access_token,
              expiresAt: Date.now() + Number(response.expires_in) * 1000
            }));
            resolve(response.access_token);
          } catch {
            reject(new Error('This browser blocked session storage. Sign-in cannot be remembered here.'));
          }
        },
        error_callback: error => {
          reject(new Error(error.type === 'popup_closed'
            ? 'Sign-in window closed. Click Sign in to try again.'
            : 'Could not open Google sign-in. Check that popups are allowed.'));
        }
      });

      client.requestAccessToken({ prompt: 'select_account' });
    });

    pending = request.finally(() => { pending = null; });
    return pending;
  }

  function signOut() {
    const token = session()?.token;
    sessionStorage.removeItem(key());
    if (token) window.google?.accounts?.oauth2?.revoke(token, () => {});
  }

  return { init, getToken, signOut, isSignedIn: () => Boolean(session()) };
})();