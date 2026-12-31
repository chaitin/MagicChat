import {
  documentWorkspacePath,
  validDocumentIntegrationID,
  type DocumentWorkspaceTarget,
} from "./document-workspace.ts";

export type StandaloneDocuments = {
  url: string;
  origins: string[];
  identity_origin: string;
  integrations?: string[];
  login_providers?: { key: string; origin: string }[];
  test_cross_site_login?: boolean;
};

function origin(raw: unknown): string {
  if (typeof raw !== "string") throw new Error("文档服务地址无效");
  const parsed = new URL(raw);
  if (
    !["http:", "https:"].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    (parsed.pathname !== "/" && parsed.pathname !== "")
  ) {
    throw new Error("文档服务地址无效");
  }
  return parsed.origin;
}

export function parseStandaloneDocuments(value: unknown): StandaloneDocuments {
  const data = value as Partial<StandaloneDocuments> | null;
  if (!data || typeof data.url !== "string" || !Array.isArray(data.origins)) {
    throw new Error("文档服务配置无效");
  }
  const origins = data.origins.map(origin);
  const loginProviders = data.login_providers?.map((provider) => {
    if (
      typeof provider.key !== "string" ||
      !provider.key ||
      /[\s/\\?#\x00-\x1f]/.test(provider.key)
    )
      throw new Error("登录配置无效");
    return { key: provider.key, origin: origin(provider.origin) };
  });
  if (
    data.integrations !== undefined &&
    (!Array.isArray(data.integrations) ||
      !data.integrations.every(validDocumentIntegrationID))
  )
    throw new Error("文档集成配置无效");
  const target = new URL(data.url);
  if (
    target.username ||
    target.password ||
    target.pathname !== "/studio/" ||
    target.search ||
    target.hash ||
    !origins.includes(target.origin)
  )
    throw new Error("文档服务地址无效");
  return {
    url: target.href,
    origins,
    identity_origin: origin(data.identity_origin),
    ...(data.test_cross_site_login === true
      ? { test_cross_site_login: true }
      : {}),
    ...(loginProviders === undefined
      ? {}
      : { login_providers: loginProviders }),
    ...(data.integrations === undefined
      ? {}
      : { integrations: data.integrations }),
  };
}

// A bounded top-level authentication round trip. Only the provider selected
// from a valid issuer login page can be visited; returning to the issuer ends
// access to the external origin. Server OAuth state/cookies validate the callback.
export class DocumentIdentityNavigation {
  private active: {
    key: string;
    origin: string;
    expires: number;
    start: string;
  } | null = null;
  private config: StandaloneDocuments;
  constructor(config: StandaloneDocuments) {
    this.config = config;
  }
  request(
    raw: string,
    from: string,
    method = "GET",
    now = Date.now(),
  ): boolean {
    try {
      const u = new URL(raw),
        frame = new URL(from);
      if (u.username || u.password || !["http:", "https:"].includes(u.protocol))
        return false;
      if (this.active && this.active.expires <= now) this.active = null;
      const start = /^\/api\/client\/auth\/third-party\/([^/]+)\/start$/.exec(
        u.pathname,
      );
      if (
        u.origin === this.config.identity_origin &&
        start &&
        method === "GET"
      ) {
        if (this.active?.start === u.href) return true;
        const resume = frame.searchParams.get("oidc_return") ?? "";
        const redirect = new URL(
          u.searchParams.get("redirect") ?? "",
          this.config.identity_origin,
        );
        const provider = this.config.login_providers?.find(
          (p) => p.key === decodeURIComponent(start[1]),
        );
        if (
          frame.origin !== this.config.identity_origin ||
          frame.pathname !== "/login" ||
          !/^\/oidc\/resume\?request=[A-Za-z0-9_-]{43}$/.test(resume) ||
          redirect.origin !== this.config.identity_origin ||
          redirect.pathname !== "/login" ||
          redirect.searchParams.get("oidc_return") !== resume ||
          redirect.searchParams.get("oidc_authenticated") !== "1" ||
          !provider
        )
          return false;
        this.active = {
          ...provider,
          start: u.href,
          expires: now + 10 * 60_000,
        };
        return true;
      }
      if (this.active) {
        if (u.origin === this.active.origin) return true;
        if (
          u.origin === this.config.identity_origin &&
          method === "GET" &&
          u.pathname ===
            `/api/client/auth/third-party/${encodeURIComponent(this.active.key)}/callback`
        )
          return true;
      }
      return false;
    } catch {
      return false;
    }
  }
  committed(raw: string) {
    try {
      const u = new URL(raw);
      if (
        (u.origin === this.config.identity_origin && u.pathname === "/login") ||
        this.config.origins.includes(u.origin)
      )
        this.active = null;
    } catch {
      this.active = null;
    }
  }
  providerRequest(raw: string): boolean {
    try {
      return (
        !!this.active &&
        this.active.expires > Date.now() &&
        new URL(raw).origin === this.active.origin
      );
    } catch {
      return false;
    }
  }
}

export function standaloneDocumentURL(
  config: StandaloneDocuments,
  target: DocumentWorkspaceTarget = {},
): string {
  documentWorkspacePath(target);
  if (target.integrationId === undefined) return config.url;
  if (!config.integrations?.includes(target.integrationId))
    throw new Error("此文档集成未配置或已停用");
  return new URL(`docs/${target.resourceId}`, config.url).href;
}

// Start a provider-owned transaction before loading the guest application.
// Only a validated workspace path may become the post-login destination.
export function documentLoginURL(
  config: StandaloneDocuments,
  destination: string,
) {
  const target = new URL(destination);
  if (
    target.origin !== new URL(config.url).origin ||
    target.username ||
    target.password ||
    target.search ||
    target.hash ||
    !/^\/studio\/(?:docs\/[A-Za-z0-9][A-Za-z0-9_-]{0,127})?$/.test(
      target.pathname,
    )
  )
    throw new Error("文档地址无效");
  if (!config.integrations?.length) return target.href;
  const login = new URL("/studio/auth/login", target.origin);
  login.searchParams.set("next", target.pathname);
  return login.href;
}

export function isStandaloneDocumentNavigation(
  raw: string,
  config: StandaloneDocuments,
): boolean {
  try {
    const target = new URL(raw);
    if (target.username || target.password) return false;
    if (config.origins.includes(target.origin)) return true;
    return isDocumentIdentityNavigation(raw, config.identity_origin);
  } catch {
    return false;
  }
}

export function isDocumentIdentityNavigation(
  raw: string,
  identityOrigin: string,
): boolean {
  try {
    const target = new URL(raw);
    return (
      !target.username &&
      !target.password &&
      target.origin === identityOrigin &&
      ["/oidc/authorize", "/oidc/resume", "/oidc/logout", "/login"].includes(
        target.pathname,
      )
    );
  } catch {
    return false;
  }
}

// Provider sessions belong to the isolated browser. MagicChat credentials never
// cross to the document origin, including deployments sharing one hostname.
export function documentProviderHeaders(
  headers: Record<string, string>,
): Record<string, string> {
  const result = { ...headers };
  for (const key of Object.keys(result)) {
    if (key.toLowerCase() === "authorization") delete result[key];
    if (key.toLowerCase() === "cookie") {
      const cookies = result[key]
        .split(";")
        .filter(
          (item) =>
            !["user_session", "admin_session"].includes(
              item.trim().split("=")[0],
            ),
        )
        .join(";")
        .trim();
      if (cookies) result[key] = cookies;
      else delete result[key];
    }
  }
  return result;
}

// The provider does not expose a reliable dirty bit. Treat an open editor as
// potentially dirty; the dashboard and identity pages do not need the guard.
export function isStandaloneDocumentEditor(
  raw: string,
  origins: readonly string[],
): boolean {
  try {
    const u = new URL(raw);
    return (
      origins.includes(u.origin) &&
      !u.username &&
      !u.password &&
      (/^\/studio\/docs\/[^/]+\/?$/.test(u.pathname) ||
        (u.pathname === "/studio/" &&
          ["doc", "md", "file"].some((key) => u.searchParams.has(key))) ||
        /^\/example\/editor\/?$/.test(u.pathname))
    );
  } catch {
    return false;
  }
}

export function isDocumentIdentityLoginAction(
  raw: string,
  method: string,
  frameURL: string,
  identityOrigin: string,
): boolean {
  try {
    const u = new URL(raw),
      frame = new URL(frameURL);
    if (
      u.origin !== identityOrigin ||
      frame.origin !== identityOrigin ||
      frame.pathname !== "/login" ||
      !/^\/oidc\/resume\?request=[A-Za-z0-9_-]{43}$/.test(
        frame.searchParams.get("oidc_return") ?? "",
      )
    )
      return false;
    return (
      (method === "GET" && u.pathname === "/api/client/info") ||
      (method === "POST" &&
        [
          "/api/client/auth/login",
          "/api/client/auth/email-code/request",
          "/api/client/auth/email-code/login",
        ].includes(u.pathname))
    );
  } catch {
    return false;
  }
}
