import type { DocumentAccess } from "@/adapters/sdk/document-session";
import { useDocumentAccess } from "@/providers/integration-provider";
import RefreshCwData from "@hugeicons/core-free-icons/dist/esm/RefreshCwIcon";
import { integrationErrorMessage } from "../../../../shared/integration-error";
import * as Crypto from "expo-crypto";
import {
  useIntegrations,
  useIntegrationModules,
} from "@/providers/integration-provider";
import {
  isStandaloneDocumentNavigation,
  isStandaloneDocumentEditor,
  DocumentIdentityNavigation,
  type StandaloneDocuments,
} from "../../../../shared/standalone-documents";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  useRouter,
  useNavigation,
  usePathname,
  useLocalSearchParams,
  useIsFocused,
} from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { Alert, AppState, Platform, View } from "react-native";
import { DocumentSurface } from "./document-surface";
import { RefreshCw } from "@/components/icons/integration-icons";
import { WebView } from "react-native-webview";
import { AppHeader } from "@/components/navigation/app-header";
import { ContentState } from "@/components/feedback/content-state";
import { DocumentLoadingState } from "./document-loading-state";
import {
  useIntegrationSession as useAuthenticatedSession,
  useIntegrationGeneration,
} from "@/providers/integration-session";
import {
  downloadWorkspaceFile,
  isWorkspaceDownload,
} from "@/data/documents/workspace-download";
import { createDocumentWorkspaceSource } from "@/data/documents/workspace-source";
import { isDocumentWorkspaceNavigation } from "../../../../shared/document-workspace";
import { documentWorkspaceThemeScript } from "../../../../shared/document-theme";
import { XGUIButton, useXGUITheme } from "@/xgui";
import {
  parseWorkspaceExportContext,
  parseStandaloneExportContext,
  type WorkspaceExportContext,
} from "@/domain/document-workspace-export";
import { documentBlobExportScript } from "../../../../shared/document-file-export";
import { DocumentExportReceiver } from "@/data/documents/file-export";
import { MobileDocumentSessionRecovery } from "@/data/documents/session-recovery";
import { documentPresentationScript } from "@/data/documents/presentation";

export function DocumentsScreen() {
  const session = useAuthenticatedSession();
  const generation = useIntegrationGeneration();
  const focused = useIsFocused();
  const { integrationId, resourceId } = useLocalSearchParams();
  const route = JSON.stringify([integrationId, resourceId]);
  const modules = useIntegrationModules();
  const qrBrowser =
    usePathname() === "/qr-webview" && Platform.OS === "android";
  const scope = JSON.stringify([
    session.id,
    session.url,
    session.userId,
    generation,
  ]);
  const [opened, setOpened] = useState<{ scope: string; route: string } | null>(
    null,
  );
  const enabled = modules?.documentsEnabled === true;
  // The QR browser clears Android's shared cookies. Retire only a background
  // preload, never an editor the user has already opened.
  if (qrBrowser && !focused && opened?.scope !== scope) return null;
  if (focused && enabled && opened?.scope !== scope)
    setOpened({ scope, route });
  if (!enabled && opened?.scope !== scope)
    return (
      <View style={{ flex: 1 }}>
        {modules && <ContentState message="文档服务未配置" />}
      </View>
    );
  // Adopt a preloaded browser only on the first activation of this stack
  // screen. A later resource change must not inherit another editor's state.
  const key =
    opened?.scope === scope && opened.route !== route
      ? JSON.stringify([scope, route])
      : scope;
  return <DocumentWorkspaceScreen key={key} />;
}

function DelayedLoading({ onReveal }: { onReveal?: () => void }) {
  const [slow, setSlow] = useState(false);
  const [canReveal, setCanReveal] = useState(false);
  const committed = !!onReveal;
  useEffect(() => {
    setCanReveal(false);
    if (!committed) return;
    // A slow page can still be showing the provider spinner. Offer a manual
    // fallback for unrecognized markup, but never reveal it on a timer.
    const timer = setTimeout(() => setCanReveal(true), 15000);
    return () => clearTimeout(timer);
  }, [committed]);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 200);
    return () => clearTimeout(timer);
  }, []);
  return slow ? (
    <>
      <DocumentLoadingState />
      {canReveal && onReveal && (
        <View style={{ position: "absolute", alignSelf: "center", bottom: 40 }}>
          <XGUIButton size="mini" onPress={onReveal}>
            查看当前页面
          </XGUIButton>
        </View>
      )}
    </>
  ) : null;
}

function createDocumentDownloadRuntime(access: DocumentAccess) {
  let downloading = false;
  const isDownloading = () => downloading;
  const setDownloading = (value: boolean) => {
    downloading = value;
  };
  return {
    isDownloading,
    setDownloading,
    fileExport: new DocumentExportReceiver(
      access,
      isDownloading,
      setDownloading,
    ),
  };
}

function DocumentWorkspaceScreen() {
  const sdk = useIntegrations();
  const focused = useIsFocused();
  const { integrationId, resourceId } = useLocalSearchParams<{
    integrationId?: string;
    resourceId?: string;
  }>();
  const access = useDocumentAccess();
  const target = useAuthenticatedSession();
  const router = useRouter();
  const navigation = useNavigation();
  const { colors, colorScheme } = useXGUITheme();
  const themeScript = documentWorkspaceThemeScript(colorScheme, target.url);
  const providerTheme = (origin?: string) =>
    `if(location.origin===${JSON.stringify(origin ?? "")})window.magicdocAppearance?.set(${JSON.stringify(colorScheme)});true;`;
  const webview = useRef<WebView>(null);
  const exportContext = useRef<WorkspaceExportContext | null>(null);
  const currentPage = useRef("");
  const authorizing = useRef(false);
  const exchange = useRef<AbortController | null>(null);
  const signedIn = useRef<StandaloneDocuments | undefined>(undefined);
  const requestKey = JSON.stringify([integrationId, resourceId]);
  const committedPage = useRef("");
  const identityNavigation = useRef<DocumentIdentityNavigation | null>(null);
  const loginEpoch = useRef(0);
  const [attempt, setAttempt] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState("");
  const [source, setSource] = useState<
    | (Awaited<ReturnType<typeof createDocumentWorkspaceSource>> & {
        requestKey: string;
      })
    | null
  >(null);
  const [displayed, setDisplayed] = useState("");
  const [presenting, setPresenting] = useState("");
  const [authenticationURL, setAuthenticationURL] = useState<string | null>(
    null,
  );
  const recoveryBridgeId = useMemo(() => Crypto.randomUUID(), [sdk, attempt]);
  const sessionRecovery = useMemo(
    () =>
      source && sdk
        ? new MobileDocumentSessionRecovery({
            origin: source.editorOrigin,
            issuer: source.workspace.identity_origin,
            bridgeId: recoveryBridgeId,
            sdk,
            currentPage: () => currentPage.current,
            onSession: (ready) => {
              signedIn.current = ready ? source.workspace : undefined;
            },
            inject: (script) => webview.current?.injectJavaScript(script),
            authentication:
              Platform.OS === "android"
                ? {
                    open: setAuthenticationURL,
                    navigate: setAuthenticationURL,
                    close: () => setAuthenticationURL(null),
                  }
                : undefined,
          })
        : null,
    [sdk, source?.editorOrigin, source?.workspace, recoveryBridgeId],
  );
  useEffect(() => {
    if (!sessionRecovery) return;
    sessionRecovery.start();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") sessionRecovery.foreground();
    });
    return () => {
      subscription.remove();
      sessionRecovery.close();
    };
  }, [sessionRecovery]);
  const downloads = useMemo(
    () => createDocumentDownloadRuntime(access),
    [access],
  );
  const fileExport = downloads.fileExport;
  useEffect(() => () => fileExport.close(), [fileExport]);
  const injectedScript =
    themeScript +
    ";\n" +
    providerTheme(source?.editorOrigin) +
    ";\n" +
    documentBlobExportScript(source?.editorOrigin ?? null, target.url) +
    ";\n" +
    (sessionRecovery?.script ?? "");
  useEffect(() => {
    webview.current?.injectJavaScript(
      themeScript + providerTheme(source?.editorOrigin),
    );
  }, [themeScript, source]);
  const identity = useMemo(
    () => `${target.id}:${target.url}:${target.userId}`,
    [target.id, target.url, target.userId],
  );
  useEffect(() => {
    let active = true;
    loginEpoch.current++;
    authorizing.current = false;
    setError("");
    exportContext.current = null;
    currentPage.current = "";
    committedPage.current = "";
    identityNavigation.current = null;
    if (!sdk) return;
    void sdk
      .then((client) =>
        createDocumentWorkspaceSource(
          target,
          { integrationId, resourceId },
          client,
          signedIn.current,
        ),
      )
      .then((value) => {
        if (active) {
          identityNavigation.current = new DocumentIdentityNavigation(
            value.workspace,
          );
          setSource({ ...value, requestKey });
        }
      })
      .catch((reason) => {
        if (active) setError(integrationErrorMessage(reason, "打开文档失败"));
      });
    return () => {
      active = false;
      loginEpoch.current++;
      exchange.current?.abort();
    };
  }, [sdk, target, identity, attempt, integrationId, resourceId, requestKey]);
  usePreventRemove(dirty, ({ data }) =>
    Alert.alert("文档尚未保存", "离开前请确认更改已保存。", [
      { text: "继续编辑", style: "cancel" },
      {
        text: "离开",
        style: "destructive",
        onPress: () => {
          navigation.dispatch(data.action);
        },
      },
    ]),
  );
  function reload() {
    const reconnect = () => {
      sessionRecovery?.close();
      loginEpoch.current++;
      fileExport.reset();
      signedIn.current = undefined;
      setPresenting("");
      setDisplayed("");
      setSource(null);
      setError("");
      setDirty(false);
      setAttempt((value) => value + 1);
    };
    if (dirty) {
      Alert.alert(
        "重新连接文档",
        "请确认文档已保存或已同步。重新连接可能丢失尚未保存的修改。",
        [
          { text: "继续编辑", style: "cancel" },
          { text: "重新连接", onPress: reconnect },
        ],
      );
      return;
    }
    reconnect();
  }
  function download(url: string) {
    if (!focused || downloads.isDownloading() || !source) return;
    downloads.setDownloading(true);
    void (async () => {
      if (/^blob:/i.test(url))
        throw new Error("导出通道尚未就绪，请重新打开文档后重试");
      await downloadWorkspaceFile(access, url, source.editorOrigin);
    })()
      .catch((reason) =>
        Alert.alert(
          "下载失败",
          reason instanceof Error ? reason.message : "请重新尝试",
        ),
      )
      .finally(() => {
        downloads.setDownloading(false);
      });
  }
  return (
    <DocumentSurface
      focused={focused}
      onBack={() => {
        if (navigation.canGoBack()) router.back();
      }}
    >
      <View style={{ flex: 1, backgroundColor: colors.background0 }}>
        <AppHeader
          title="文档"
          onBackPress={() => router.back()}
          actions={[
            { icon: RefreshCwData, label: "重新连接文档", onPress: reload },
          ]}
        />
        <View style={{ flex: 1 }}>
          {error ? (
            <ContentState message={error} />
          ) : source ? (
            <WebView
              key={JSON.stringify([identity, attempt, source.workspace])}
              ref={webview}
              style={{
                flex: 1,
                backgroundColor: colors.background0,
              }}
              pointerEvents={displayed === requestKey ? "auto" : "none"}
              accessibilityElementsHidden={displayed !== requestKey}
              importantForAccessibility={
                displayed === requestKey ? "auto" : "no-hide-descendants"
              }
              source={{ uri: source.uri }}
              injectedJavaScriptBeforeContentLoaded={injectedScript}
              injectedJavaScriptBeforeContentLoadedForMainFrameOnly={false}
              onLoadEnd={() =>
                webview.current?.injectJavaScript(
                  themeScript +
                    providerTheme(source?.editorOrigin) +
                    ";\n" +
                    (sessionRecovery?.script ?? ""),
                )
              }
              onNavigationStateChange={({ url, loading }) => {
                if (source.requestKey !== requestKey) return;
                sessionRecovery?.navigated(url);
                if (!loading) {
                  committedPage.current = url;
                  identityNavigation.current?.committed(url);
                  const current = new URL(url, source.uri);
                  const destination = new URL(source.destination);
                  if (
                    current.origin === destination.origin &&
                    current.pathname.replace(/\/$/, "") ===
                      destination.pathname.replace(/\/$/, "")
                  ) {
                    if (displayed !== requestKey) {
                      setPresenting(requestKey);
                      webview.current?.injectJavaScript(
                        documentPresentationScript(
                          current.origin,
                          current.pathname,
                          recoveryBridgeId,
                          Platform.OS === "ios",
                        ),
                      );
                    }
                  } else if (
                    current.origin === destination.origin &&
                    current.pathname === "/studio/" &&
                    source.uri !== source.destination &&
                    displayed !== requestKey
                  ) {
                    // Some providers return to their dashboard after a callback.
                    setSource({ ...source, uri: source.destination });
                  } else if (
                    (current.origin === source.workspace.identity_origin &&
                      current.pathname === "/login") ||
                    (current.origin === source.editorOrigin &&
                      current.pathname === "/studio/login")
                  ) {
                    setDisplayed(requestKey);
                  }
                }
                if (currentPage.current !== url) fileExport.reset();
                currentPage.current = url;
                if (!loading && !isDocumentWorkspaceNavigation(url, target.url))
                  setDirty(
                    isStandaloneDocumentEditor(url, source.workspace.origins),
                  );
              }}
              incognito
              sharedCookiesEnabled={false}
              thirdPartyCookiesEnabled={false}
              javaScriptCanOpenWindowsAutomatically={false}
              setSupportMultipleWindows={false}
              allowsBackForwardNavigationGestures={false}
              mixedContentMode="never"
              originWhitelist={["http://*", "https://*", "blob:*"]}
              onShouldStartLoadWithRequest={(request) => {
                if (source.requestKey !== requestKey) return false;
                if (sessionRecovery?.navigation(request.url)) return false;
                const navigation = new URL(request.url, source.uri);
                if (
                  navigation.origin === source.workspace.identity_origin &&
                  navigation.pathname === "/oidc/native-session"
                )
                  return false;
                if (
                  navigation.origin === source.workspace.identity_origin &&
                  navigation.pathname === "/oidc/authorize" &&
                  request.isTopFrame !== false
                ) {
                  if (authorizing.current || !sdk) return false;
                  try {
                    if (
                      !source.workspace.origins.includes(
                        new URL(
                          navigation.searchParams.get("redirect_uri") ?? "",
                        ).origin,
                      )
                    )
                      return false;
                  } catch {
                    return false;
                  }
                  if (
                    navigation.searchParams.get("prompt") === "login" ||
                    navigation.searchParams.has("max_age")
                  )
                    return true;
                  authorizing.current = true;
                  const epoch = loginEpoch.current;
                  const controller = new AbortController();
                  exchange.current = controller;
                  const transaction = Crypto.randomUUID();
                  const authorizeUrl = request.url;
                  void sdk
                    .then((client) =>
                      client.documents.reauthenticate(
                        { authorizeUrl, transaction },
                        { signal: controller.signal },
                      ),
                    )
                    .then(({ callbackUrl }) => {
                      if (epoch !== loginEpoch.current) return;
                      authorizing.current = false;
                      setSource({ ...source, uri: callbackUrl });
                    })
                    .catch((reason) => {
                      if (epoch !== loginEpoch.current) return;
                      authorizing.current = false;
                      setError(integrationErrorMessage(reason, "文档登录失败"));
                    });
                  return false;
                }
                if (/^blob:/i.test(request.url)) {
                  download(request.url);
                  return false;
                }
                if (
                  isWorkspaceDownload(
                    request.url,
                    target.url,
                    source.editorOrigin,
                  )
                ) {
                  download(request.url);
                  return false;
                }
                return (
                  request.isTopFrame === false ||
                  identityNavigation.current?.request(
                    request.url,
                    committedPage.current,
                  ) === true ||
                  isStandaloneDocumentNavigation(
                    request.url,
                    source.workspace,
                  ) ||
                  isDocumentWorkspaceNavigation(request.url, target.url)
                );
              }}
              onFileDownload={(event) =>
                download(event.nativeEvent.downloadUrl)
              }
              onMessage={(event) => {
                try {
                  const message = JSON.parse(event.nativeEvent.data);
                  if (message.type === "document-present") {
                    const sender = event.nativeEvent.url;
                    if (
                      source.requestKey === requestKey &&
                      message.bridgeId === recoveryBridgeId &&
                      message.page === committedPage.current &&
                      message.page === currentPage.current &&
                      (sender === message.page ||
                        (Platform.OS === "android" &&
                          (sender === source.editorOrigin ||
                            sender === source.editorOrigin + "/"))) &&
                      new URL(message.page).origin === source.editorOrigin &&
                      new URL(message.page).pathname.replace(/\/$/, "") ===
                        new URL(source.destination).pathname.replace(/\/$/, "")
                    )
                      setDisplayed(requestKey);
                    return;
                  }
                  if (sessionRecovery?.message(message, event.nativeEvent.url))
                    return;
                  if (!focused) return;
                  if (
                    message.type === "document-dirty" &&
                    typeof message.dirty === "boolean" &&
                    isDocumentWorkspaceNavigation(
                      event.nativeEvent.url,
                      target.url,
                    )
                  )
                    setDirty(message.dirty);
                  if (message.type === "document-download-context")
                    exportContext.current = parseWorkspaceExportContext(
                      message,
                      event.nativeEvent.url,
                      target.url,
                    );
                  if (
                    message.type === "document-blob-download" &&
                    typeof message.url === "string" &&
                    /^blob:/i.test(message.url)
                  )
                    download(message.url);
                  if (message.type === "document-file-export") {
                    const sender =
                      message.standalone === true
                        ? parseStandaloneExportContext(
                            message,
                            event.nativeEvent.url,
                            currentPage.current,
                            source.editorOrigin,
                          )
                        : parseWorkspaceExportContext(
                            {
                              ...message,
                              type: "document-download-context",
                              documentType: message.documentType,
                            },
                            event.nativeEvent.url,
                            target.url,
                          );
                    if (
                      (sender?.standalone ||
                        sender?.documentId ===
                          exportContext.current?.documentId) &&
                      ["document", "markdown"].includes(
                        sender?.documentType ?? "",
                      )
                    ) {
                      const context = sender?.standalone
                        ? sender
                        : exportContext.current;
                      const page = currentPage.current;
                      const acknowledge = (ok: boolean) => {
                        if (
                          (sender?.standalone
                            ? currentPage.current !== page
                            : exportContext.current !== context) ||
                          !["start", "chunk"].includes(message.phase)
                        )
                          return;
                        const detail = {
                          documentId: sender!.documentId,
                          id: message.id,
                          index: message.phase === "start" ? -1 : message.index,
                          ok,
                        };
                        webview.current?.injectJavaScript(
                          `window.dispatchEvent(new CustomEvent("magicchat-native-file-export-ack",{detail:${JSON.stringify(detail)}}));true;`,
                        );
                      };
                      void fileExport
                        .receive(message, context)
                        .then((accepted) => acknowledge(accepted))
                        .catch((reason) => {
                          acknowledge(false);
                          Alert.alert(
                            "下载失败",
                            reason instanceof Error
                              ? reason.message
                              : "文档导出失败",
                          );
                        });
                    }
                  }
                } catch {
                  /* Non-document messages have no native capability. */
                }
              }}
              onError={() => {
                if (!dirty && source.requestKey === requestKey)
                  setError("无法连接文档服务，请检查网络后重新连接");
              }}
              onHttpError={(event) => {
                if (
                  !dirty &&
                  source.requestKey === requestKey &&
                  event.nativeEvent.statusCode >= 400 &&
                  (event.nativeEvent.url === currentPage.current ||
                    event.nativeEvent.url === source.uri)
                )
                  setError(
                    event.nativeEvent.statusCode === 401
                      ? "文档登录已过期，请重新连接"
                      : "文档服务请求失败，请重新连接",
                  );
              }}
            />
          ) : null}
          {focused && !error && displayed !== requestKey && (
            <View
              style={{
                position: "absolute",
                top: 0,
                backgroundColor: colors.background0,
                bottom: 0,
                left: 0,
                right: 0,
              }}
            >
              <DelayedLoading
                key={requestKey}
                onReveal={
                  presenting === requestKey
                    ? () => setDisplayed(requestKey)
                    : undefined
                }
              />
            </View>
          )}
        </View>
        {authenticationURL && source && sessionRecovery && (
          <WebView
            key={recoveryBridgeId}
            source={{ uri: authenticationURL }}
            containerStyle={{
              position: "absolute",
              top: 0,
              left: 0,
              width: 1,
              height: 1,
              flex: 0,
              opacity: 0,
            }}
            style={{ width: 1, height: 1, flex: 0 }}
            pointerEvents="none"
            accessible={false}
            // Android CookieManager is app-scoped. Do not enable incognito here:
            // mounting another incognito WebView clears the editor's cookies.
            incognito={false}
            sharedCookiesEnabled={false}
            thirdPartyCookiesEnabled={false}
            javaScriptEnabled={false}
            domStorageEnabled={false}
            cacheEnabled={false}
            javaScriptCanOpenWindowsAutomatically={false}
            setSupportMultipleWindows={false}
            mixedContentMode="never"
            originWhitelist={["http://*", "https://*"]}
            onShouldStartLoadWithRequest={(request) => {
              if (sessionRecovery.navigation(request.url)) return false;
              try {
                const url = new URL(request.url);
                if (
                  !url.username &&
                  !url.password &&
                  url.origin === source.editorOrigin &&
                  [
                    "/studio/auth/login",
                    "/studio/auth/callback",
                    "/studio/",
                  ].includes(url.pathname)
                )
                  return true;
              } catch {}
              sessionRecovery.authenticationFailed();
              return false;
            }}
            onLoadEnd={(event) =>
              sessionRecovery.authenticationLoaded(event.nativeEvent.url)
            }
            onError={() => sessionRecovery.authenticationFailed()}
            onHttpError={() => sessionRecovery.authenticationFailed()}
          />
        )}
      </View>
    </DocumentSurface>
  );
}
