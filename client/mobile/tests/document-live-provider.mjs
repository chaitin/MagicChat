// Opt-in LAN integration fixture. Credentials stay in the native host process.
import assert from "node:assert/strict";
import https from "node:https";
import { readFile } from "node:fs/promises";
import { createIntegrations } from "../../integrations/dist/typescript/integrations.js";
import { desktopIntegrationHost } from "../../integrations/dist/hosts/integration-desktop.js";
import { documentSessionRecoveryScript } from "../../shared/document-session-recovery.ts";

export async function liveDocumentProvider(authFile) {
  const auth = JSON.parse(await readFile(authFile, "utf8"));
  const chat = process.env.DOCUMENT_CHAT_ORIGIN;
  assert.ok(chat, "Set DOCUMENT_CHAT_ORIGIN for live integration");
  let exchanges = 0;
  const client = await createIntegrations({
    serverId: "live-document-test",
    serverUrl: chat,
    userId: auth.user.id,
    host: desktopIntegrationHost(async (op) => {
      const external = op.action === "external";
      if (external) {
        assert.equal(op.url, chat + "/oidc/native-code");
        assert.equal(op.headers?.Authorization, undefined);
        exchanges++;
      }
      const body =
        op.body == null
          ? undefined
          : op.form
            ? new URLSearchParams(op.body).toString()
            : JSON.stringify(op.body);
      const value = await new Promise((resolve, reject) => {
        // Test-only trust for the explicitly selected LAN identity service.
        const request = https.request(
          external ? op.url : chat + "/api/client" + op.path,
          {
            method: op.method,
            rejectUnauthorized: false,
            headers: {
              "Content-Type": op.form
                ? "application/x-www-form-urlencoded"
                : "application/json",
              ...(external
                ? {}
                : { Authorization: "Bearer " + auth.mobile_session.token }),
            },
          },
          (response) => {
            let text = "";
            response.on("data", (chunk) => (text += chunk));
            response.on("end", () => {
              try {
                if (response.statusCode >= 400)
                  throw Error("HTTP " + response.statusCode);
                resolve(JSON.parse(text));
              } catch (error) {
                reject(error);
              }
            });
          },
        );
        request.setTimeout(15000, () =>
          request.destroy(Error("Live request timed out")),
        );
        request.on("error", reject);
        request.end(body);
      });
      if (external || op.raw) return value;
      assert.equal(value.success, true);
      return value.data;
    }),
  });
  const workspace = await client.documents.workspace();
  const origin = new URL(workspace.url).origin;
  const script =
    documentSessionRecoveryScript(origin, "native-document-smoke") +
    `
  (() => {
    if (window.top !== window || location.origin !== ${JSON.stringify(origin)} ||
        !/^\\/studio\\/(docs\\/[^/]+\\/?)?$/.test(location.pathname) || window.__liveInstalled) return;
    window.__liveInstalled = true;
    const send = value => window.ReactNativeWebView.postMessage(JSON.stringify(value));
    const fail = error => send({ testComplete: false, message: String(error.message || error) });
    const wait = async (test, label) => {
      const end = Date.now() + 60000;
      while (true) {
        try { if (await test()) return; } catch { /* Navigation or transient network failure. */ }
        if (Date.now() > end) throw Error('Timed out: ' + label);
        await new Promise(resolve => setTimeout(resolve, 200));
      }
    };
    const api = async (path, body) => {
      const r = await fetch(path, { credentials: 'same-origin', cache: 'no-store',
        ...(body === undefined ? {} : {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)}) });
      if (!r.ok) throw Error('Provider HTTP ' + r.status);
      return r.json();
    };
    const marker = sessionStorage.liveMarker || ('native-draft-' + Date.now());
    sessionStorage.liveMarker = marker;
    window.__liveRecovered = () => { void (async () => {
      if (window.__liveDocument !== document || window.__liveEditor !== document.querySelector('[aria-label="文档正文"]'))
        throw Error('Editor instance changed during recovery');
      await wait(async () => JSON.stringify((await api('/studio/api/documents/' + sessionStorage.liveDocument)).content).includes(marker), 'durable editor save');
      sessionStorage.liveStage = 'reopen'; location.reload();
    })().catch(fail); };
    window.__liveExpire = () => { void (async () => {
      const expired = await api('/studio/auth/session');
      if (expired.user !== null) throw Error('Provider session was not expired');
      const el = window.__liveEditor; el.focus();
      const range = document.createRange(); range.selectNodeContents(el); range.collapse(false);
      const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
      document.execCommand('insertText', false, marker);
      if (!el.textContent.includes(marker)) throw Error('Draft insertion failed');
      window.dispatchEvent(new CustomEvent('magicchat-document-recovery', {detail:{bridgeId:'native-document-smoke', action:'check'}}));
    })().catch(fail); };
    void (async () => {
      await wait(async () => (await api('/studio/auth/session')).user?.id, 'initial login');
      if (!sessionStorage.liveDocument) {
        const created = await api('/studio/api/documents/', {name:'自动登录原生联调-' + new Date().toISOString(), content:{type:'doc', content:[{type:'paragraph', content:[{type:'text', text:'native baseline'}]}]}});
        sessionStorage.liveDocument = created.id;
        location.href = '/studio/docs/' + created.id; return;
      }
      await wait(() => document.querySelector('[aria-label="文档正文"][contenteditable="true"]'), 'real editor');
      if (sessionStorage.liveStage === 'reopen') {
        await wait(() => document.querySelector('[aria-label="文档正文"]').textContent.includes(marker), 'reopened content');
        await api('/studio/api/knowledge/', {action:'trash-file', key:'rich:' + sessionStorage.liveDocument});
        send({testComplete:true, message:'Real MagicDoc OIDC recovered, original editor retained, draft saved and reopened; test document moved to trash'});
        return;
      }
      window.__liveDocument = document;
      window.__liveEditor = document.querySelector('[aria-label="文档正文"]');
      await new Promise(resolve => setTimeout(resolve, 1200));
      send({testAction:'prepared'});
    })().catch(fail);
  })(); true;`;
  return {
    client,
    config: { origin, documentURL: workspace.url, script },
    exchanges: () => exchanges,
  };
}
