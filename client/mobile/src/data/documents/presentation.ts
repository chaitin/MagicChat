// A finished navigation can still be an empty shell or a provider spinner.
// Only report presentation; this message never authorizes a session or export.
export function documentPresentationScript(
  origin: string,
  pathname: string,
  bridgeId: string,
  waitForPaint: boolean,
) {
  return String.raw`(() => {
    if (window !== top || location.origin !== ${JSON.stringify(origin)} ||
        location.pathname !== ${JSON.stringify(pathname)}) return;
    const bridgeId = ${JSON.stringify(bridgeId)};
    const page = location.href;
    const check = () => {
      if (location.href !== page) return stop();
      const body = document.body;
      if (!body) return;
      const editor = body.querySelector('[aria-label="文档正文"], .ProseMirror, .cm-editor');
      if (!editor) {
        const text = body.innerText.trim();
        if (!text || /^(?:正在(?:打开|加载)(?:文档|文件)|(?:正在)?加载中)[.…。\s]*$/m.test(text)) return;
        // The studio can mount its toolbar before the editor. Do not reveal
        // that intermediate shell. Login, denial and failure remain visible.
        if (location.pathname.startsWith('/studio/docs/') &&
            !/登录|权限|无权|拒绝|不存在|删除|失败|出错|错误|无法|重试|不可用|未找到|过期|访问受限/.test(text) &&
            !body.querySelector('iframe, [role="alert"], form, textarea')) return;
      }
      stop();
      const present = () => {
        if (location.href === page) window.ReactNativeWebView?.postMessage(JSON.stringify({ type: 'document-present', bridgeId, page }));
      };
      // WKWebView can still show the previous frame at DOM readiness.
      // A covered Android WebView need not deliver animation frames at all.
      if (${waitForPaint}) requestAnimationFrame(() => requestAnimationFrame(present));
      else present();
    };
    const observer = new MutationObserver(check);
    function stop() {
      observer.disconnect();
      window.removeEventListener('pagehide', stop);
    }
    window.addEventListener('pagehide', stop);
    observer.observe(document, { childList: true, subtree: true, characterData: true });
    check();
  })();true;`;
}
