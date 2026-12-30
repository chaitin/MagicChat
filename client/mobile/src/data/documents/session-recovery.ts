import type { IntegrationClient } from "@/adapters/sdk/contracts";
import {
  documentSessionRecoveryCommand,
  documentSessionRecoveryScript,
} from "../../../../shared/document-session-recovery";

type RecoveryOptions = {
  origin: string;
  issuer: string;
  bridgeId: string;
  sdk: Promise<IntegrationClient>;
  currentPage(): string;
  inject(script: string): void;
  onSession?(ready: boolean): void;
  authentication?: {
    open(url: string): void;
    navigate(url: string): void;
    close(): void;
  };
};

/** Owns only the native navigation/SDK handoff. Recovery never replaces source. */
export class MobileDocumentSessionRecovery {
  private closed = false;
  private pending?: {
    id: string;
    authorizing: boolean;
    controller: AbortController;
  };
  readonly script: string;
  private readonly options: RecoveryOptions;

  constructor(options: RecoveryOptions) {
    this.options = options;
    this.script = documentSessionRecoveryScript(
      options.origin,
      options.bridgeId,
    );
  }

  private workspace(raw: string) {
    try {
      const u = new URL(raw);
      return (
        u.origin === this.options.origin &&
        !u.username &&
        !u.password &&
        (u.pathname === "/studio/" ||
          /^\/studio\/docs\/[^/]+\/?$/.test(u.pathname))
      );
    } catch {
      return false;
    }
  }

  private send(
    action: Parameters<typeof documentSessionRecoveryCommand>[2],
    callbackUrl?: string,
  ) {
    if (this.closed || !this.workspace(this.options.currentPage())) return;
    this.options.inject(
      documentSessionRecoveryCommand(
        this.options.origin,
        this.options.bridgeId,
        action,
        this.pending?.id,
        callbackUrl,
      ),
    );
  }

  private sender(from: string, page: unknown) {
    const current = this.options.currentPage();
    if (!this.workspace(current)) return false;
    if (from === current) return page === undefined || page === current;
    // Android's WebMessageListener supplies sourceOrigin rather than the
    // frame URL. Bind that origin to the injected top-frame page and this
    // view's bridge ID; never accept arbitrary same-origin paths or stale pages.
    return (
      !!this.options.authentication &&
      (from === this.options.origin || from === this.options.origin + "/") &&
      page === current
    );
  }

  message(message: unknown, from: string): boolean {
    const data = message as {
      type?: string;
      bridgeId?: string;
      state?: string;
      requestId?: string;
      page?: string;
    };
    if (data?.type !== "document-session-recovery") return false;
    if (
      this.closed ||
      data.bridgeId !== this.options.bridgeId ||
      !this.sender(from, data.page)
    )
      return true;
    if (data.state === "ready" || data.state === "recovered")
      this.options.onSession?.(true);
    if (data.state === "expired" || data.state === "stopped")
      this.options.onSession?.(false);
    if (data.state === "stopped") {
      this.close();
      return true;
    }
    if (
      data.state === "expired" &&
      !this.pending &&
      typeof data.requestId === "string" &&
      data.requestId.startsWith(this.options.bridgeId + "-") &&
      data.requestId.length <= 256
    ) {
      this.pending = {
        id: data.requestId,
        authorizing: false,
        controller: new AbortController(),
      };
      if (this.options.authentication)
        this.options.authentication.open(
          this.options.origin + "/studio/auth/login?next=%2Fstudio%2F",
        );
      else this.send("start");
    } else if (
      ["recovered", "failed"].includes(data.state ?? "") &&
      data.requestId === this.pending?.id
    ) {
      this.pending?.controller.abort();
      this.pending = undefined;
      this.options.authentication?.close();
    }
    return true;
  }

  /** Return true only when this recovery consumes a navigation. Android does
   * not report isTopFrame; the in-page transaction supplies the correlation. */
  navigation(raw: string): boolean {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return false;
    }
    if (
      (url.origin === this.options.origin &&
        ["/studio/auth/logout", "/studio/auth/signed-out"].includes(
          url.pathname,
        )) ||
      (url.origin === this.options.issuer && url.pathname === "/oidc/logout")
    ) {
      this.options.onSession?.(false);
      this.close();
      return false;
    }
    const current = this.pending;
    if (
      this.closed ||
      !current ||
      url.origin !== this.options.issuer ||
      url.pathname !== "/oidc/authorize"
    )
      return false;
    if (current.authorizing) return true;
    current.authorizing = true;
    const page = this.options.currentPage();
    void this.options.sdk
      .then((client) => {
        if (
          this.closed ||
          this.pending !== current ||
          !this.workspace(page) ||
          this.options.currentPage() !== page
        )
          throw new Error("Document page changed");
        return client.documents.reauthenticate(
          { authorizeUrl: raw, transaction: current.id },
          {
            signal: current.controller.signal,
          },
        );
      })
      .then(({ callbackUrl }) => {
        if (
          this.closed ||
          this.pending !== current ||
          this.options.currentPage() !== page
        )
          return;
        if (this.options.authentication)
          this.options.authentication.navigate(callbackUrl);
        else this.send("callback", callbackUrl);
      })
      .catch(() => {
        if (
          this.closed ||
          this.pending !== current ||
          this.options.currentPage() !== page
        )
          return;
        this.send("failed");
        this.pending = undefined;
        this.options.authentication?.close();
      });
    return true;
  }

  foreground() {
    this.send("check");
  }

  start() {
    this.closed = false;
    this.options.inject(this.script);
  }

  authenticationLoaded(url: string) {
    if (this.pending?.authorizing && url === this.options.origin + "/studio/")
      this.send("verify");
  }

  authenticationFailed() {
    this.send("failed");
    this.pending?.controller.abort();
    this.pending = undefined;
    this.options.authentication?.close();
  }

  navigated(url: string) {
    if (url === this.options.currentPage()) return;
    this.pending?.controller.abort();
    this.pending = undefined;
    this.options.authentication?.close();
  }

  close() {
    if (this.closed) return;
    this.send("stop");
    this.closed = true;
    this.pending?.controller.abort();
    this.pending = undefined;
    this.options.authentication?.close();
  }
}
