const Auth = (() => {
  let tokenClient, accessToken = null, expiresAt = 0;

  function init(onReady) {
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: APP_CONFIG.CLIENT_ID,
      scope: APP_CONFIG.SCOPES,
      callback: () => {}
    });
    onReady && onReady();
  }

  // Resolves with a valid token; prompts only if needed.
  function getToken(interactive = true) {
    if (accessToken && Date.now() < expiresAt - 60000) return Promise.resolve(accessToken);
    return new Promise((resolve, reject) => {
      tokenClient.callback = (resp) => {
        if (resp.error) return reject(new Error(resp.error));
        accessToken = resp.access_token;
        expiresAt = Date.now() + resp.expires_in * 1000;
        resolve(accessToken);
      };
      tokenClient.requestAccessToken({ prompt: interactive && !accessToken ? 'consent' : '' });
    });
  }

  function signOut() {
    if (accessToken) google.accounts.oauth2.revoke(accessToken);
    accessToken = null; expiresAt = 0;
  }

  return { init, getToken, signOut, isSignedIn: () => !!accessToken };
})();