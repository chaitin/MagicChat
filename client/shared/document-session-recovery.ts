/** Runs only in a native document WebView's top frame. The temporary sandboxed
 * iframe shares that WebView's cookie store; its scripts never run. */
export function documentSessionRecoveryScript(
  origin: string,
  bridgeId: string,
): string {
  return `(() => {
    if (window.top !== window || location.origin !== ${JSON.stringify(origin)}) return;
    const bridgeId = ${JSON.stringify(bridgeId)};
    const previous = window.__magicchatDocumentRecovery;
    // At document start the first ready message can precede the native URL
    // commit. Re-announce on load end without starting another session probe.
    if (previous?.id === bridgeId) { previous.report?.(); return; }
    previous?.close();
    const providerOrigin = location.origin;
    const originalFetch = window.fetch;
    let account, checking = false, stopped = false, pending = null;
    let attempts = 0, retryAt = 0, healthySince = 0, serial = 0;
    const controllers = new Set();
    const send = (state, requestId) => window.ReactNativeWebView?.postMessage(JSON.stringify({
      type: 'document-session-recovery', bridgeId, state, requestId, page: location.href
    }));
    const workspace = () => location.origin === providerOrigin &&
      (location.pathname === '/studio/' || /^\\/studio\\/docs\\/[^/]+\\/?$/.test(location.pathname));
    const read = async () => {
      const controller = new AbortController();
      controllers.add(controller);
      const timer = setTimeout(() => controller.abort(), 10000);
      try {
        const response = await originalFetch.call(window, '/studio/auth/session', {
          credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal
        });
        if (response.status === 401) return null;
        if (!response.ok) throw new Error('Session temporarily unavailable');
        const value = await response.json();
        if (value.enabled !== true) return undefined;
        if (value.user === null) return null;
        return typeof value.user?.id === 'string' && value.user.id ? value.user.id : undefined;
      } finally { clearTimeout(timer); controllers.delete(controller); }
    };
    const finish = (state) => {
      if (!pending) return;
      const current = pending;
      pending = null;
      clearTimeout(current.timer);
      current.frame?.remove();
      send(state, current.id);
    };
    const close = () => {
      if (stopped) return;
      stopped = true;
      clearInterval(interval);
      finish('stopped');
      for (const controller of controllers) controller.abort();
      for (const event of ['focus', 'online', 'pageshow']) window.removeEventListener(event, check);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('magicchat-document-recovery', command);
      if (window.fetch === observeLogout) window.fetch = originalFetch;
      if (window.__magicchatDocumentRecovery?.id === bridgeId) delete window.__magicchatDocumentRecovery;
    };
    const check = async () => {
      if (stopped || checking || pending || !workspace()) return;
      checking = true;
      try {
        const user = await read();
        if (stopped || !workspace() || user === undefined) return;
        if (user) {
          if (account && account !== user) { close(); send('stopped'); return; }
          const first = !account;
          account = user;
          healthySince ||= Date.now();
          if (Date.now() - healthySince >= 300000) attempts = 0;
          if (first) send('ready');
          return;
        }
        healthySince = 0;
        if (!account || attempts >= 3 || Date.now() < retryAt) return;
        attempts++;
        retryAt = Date.now() + (attempts === 1 ? 30000 : 120000);
        const id = bridgeId + '-' + (++serial);
        pending = { id, frame: null, timer: setTimeout(() => finish('failed'), 30000) };
        send('expired', id);
      } catch { /* Offline is not logout. Keep the provider's error UI. */ }
      finally { checking = false; }
    };
    const command = (event) => {
      const data = event.detail;
      if (stopped || !workspace() || data?.bridgeId !== bridgeId) return;
      if (data.action === 'stop') { close(); return; }
      if (data.action === 'check') { void check(); return; }
      const current = pending;
      if (!current || data.requestId !== current.id) return;
      if (data.action === 'failed') { finish('failed'); return; }
      if (data.action === 'verify') { void verify(current); return; }
      if (data.action === 'start' && !current.frame) {
        const frame = document.createElement('iframe');
        frame.hidden = true;
        frame.setAttribute('sandbox', 'allow-same-origin allow-forms');
        current.frame = frame;
        frame.onload = () => {
          if (stopped || pending !== current) return;
          try {
            if (frame.contentWindow.location.origin !== providerOrigin ||
                frame.contentWindow.location.pathname !== '/studio/') return;
          } catch { return; }
          void verify(current);
        };
        frame.src = '/studio/auth/login?next=%2Fstudio%2F';
        document.body.appendChild(frame);
      } else if (data.action === 'callback' && current.frame && !current.callback) {
        try {
          const callback = new URL(data.callbackUrl);
          if (callback.origin !== providerOrigin || callback.pathname !== '/studio/auth/callback' ||
              callback.username || callback.password || callback.hash) { finish('failed'); return; }
          current.callback = true;
          current.frame.src = callback.href;
        } catch { finish('failed'); }
      }
    };
    const verify = async (current) => {
      if (!current.verifying) {
        current.verifying = true;
        void (async () => {
          const user = await read();
          if (stopped || pending !== current || !workspace()) return;
          if (user && user !== account) { close(); return; }
          if (user !== account) { finish('failed'); return; }
          healthySince = Date.now();
          if (typeof BroadcastChannel !== 'undefined') {
            const channel = new BroadcastChannel('magicdoc-session');
            channel.postMessage('check'); channel.close();
          }
          window.dispatchEvent(new Event('focus'));
          finish('recovered');
        })().catch(() => { if (pending === current) finish('failed'); });
      }
    };
    const visible = () => { if (!document.hidden) void check(); };
    // Observe only the provider's explicit logout; do not wrap response bodies
    // or change the editor's request/retry behavior.
    function observeLogout(input, options) {
      try {
        const url = new URL(typeof input === 'string' ? input : input.url, location.href);
        const method = options?.method || input?.method || 'GET';
        if (url.origin === providerOrigin && url.pathname === '/studio/auth/logout' &&
            method.toUpperCase() === 'POST') { close(); send('stopped'); }
      } catch {}
      return originalFetch.call(this, input, options);
    }
    window.fetch = observeLogout;
    const interval = setInterval(check, 15000);
    for (const event of ['focus', 'online', 'pageshow']) window.addEventListener(event, check);
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('magicchat-document-recovery', command);
    const report = () => {
      if (!stopped && account && healthySince && !pending && workspace()) send('ready');
    };
    window.__magicchatDocumentRecovery = { id: bridgeId, close, report };
    void check();
  })(); true;`;
}

export function documentSessionRecoveryCommand(
  origin: string,
  bridgeId: string,
  action: "start" | "callback" | "failed" | "stop" | "check" | "verify",
  requestId?: string,
  callbackUrl?: string,
): string {
  const detail = { bridgeId, action, requestId, callbackUrl };
  return `if(window.top===window && location.origin===${JSON.stringify(origin)})window.dispatchEvent(new CustomEvent('magicchat-document-recovery',{detail:${JSON.stringify(detail)}}));true;`;
}
