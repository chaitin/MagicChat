package uimedia

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"

	uiapp "app/internal/application/uimessages"
	"app/internal/media"
	"app/internal/uimessage"
)

var reservedPrefixes = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"), netip.MustParsePrefix("192.0.0.0/24"), netip.MustParsePrefix("192.0.2.0/24"), netip.MustParsePrefix("192.88.99.0/24"), netip.MustParsePrefix("198.18.0.0/15"), netip.MustParsePrefix("198.51.100.0/24"), netip.MustParsePrefix("203.0.113.0/24"), netip.MustParsePrefix("240.0.0.0/4"), netip.MustParsePrefix("2001::/23"), netip.MustParsePrefix("2001:db8::/32"), netip.MustParsePrefix("2002::/16"), netip.MustParsePrefix("3fff::/20"),
}

func PublicAddresses(ctx context.Context, host string) ([]netip.Addr, error) {
	addrs, err := resolveAllowedAddresses(ctx, host)
	if err != nil {
		var dns *net.DNSError
		if errors.As(err, &dns) || ctx.Err() != nil {
			return nil, newError("internal_error", "资源域名暂时无法解析")
		}
		return nil, forbiddenResource()
	}
	for _, addr := range addrs {
		if !addr.IsGlobalUnicast() || (addr.Is6() && !netip.MustParsePrefix("2000::/3").Contains(addr)) {
			return nil, forbiddenResource()
		}
		for _, prefix := range reservedPrefixes {
			if prefix.Contains(addr) {
				return nil, forbiddenResource()
			}
		}
	}
	return addrs, nil
}
func NewHTTPClient() *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	transport.DisableCompression = true
	dialer := &net.Dialer{Timeout: 5 * time.Second}
	transport.DialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(address)
		if err != nil {
			return nil, err
		}
		addrs, err := PublicAddresses(ctx, host)
		if err != nil {
			return nil, err
		}
		var last error
		for _, addr := range addrs {
			conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(addr.String(), port))
			if err == nil {
				return conn, nil
			}
			last = err
		}
		return nil, last
	}
	return &http.Client{Transport: transport, Timeout: 15 * time.Second, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) > 3 {
			return uiapp.Error{Code: "request_too_large", Message: "资源重定向次数超限", RejectMessage: true}
		}
		if err := uimessage.ValidateURL(req.URL.String()); err != nil {
			return forbiddenResource()
		}
		if _, err := PublicAddresses(req.Context(), req.URL.Hostname()); err != nil {
			return err
		}
		return nil
	}}
}

type Resources struct{ Client *http.Client }

func (r Resources) Download(ctx context.Context, source string, maxBytes int64) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, source, nil)
	if err != nil {
		return nil, newError("invalid_request", "资源地址无效")
	}
	req.Header.Set("User-Agent", "MagicChat UI Media")
	response, err := r.Client.Do(req)
	if err != nil {
		var failure uiapp.Error
		if errors.As(err, &failure) {
			return nil, failure
		}
		return nil, newError("internal_error", "资源下载暂时失败")
	}
	defer response.Body.Close()
	if response.StatusCode == 429 {
		return nil, uiapp.Error{Code: "rate_limited", Message: "应用资源接入繁忙，请稍后重试", RetryAfterSeconds: 5}
	}
	if response.StatusCode >= 500 {
		return nil, newError("internal_error", "资源服务暂时不可用")
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, newError("invalid_request", "资源不可用")
	}
	if response.ContentLength > maxBytes {
		return nil, newError("request_too_large", "资源字节数超限")
	}
	content, err := io.ReadAll(io.LimitReader(response.Body, maxBytes+1))
	if err != nil {
		return nil, newError("internal_error", "资源下载暂时失败")
	}
	if int64(len(content)) > maxBytes {
		return nil, newError("request_too_large", "资源字节数超限")
	}
	return content, nil
}

func forbiddenResource() error {
	return uiapp.Error{Code: "invalid_request", Message: "禁止的资源地址", RejectMessage: true}
}
func newError(code, message string) error { return uiapp.Error{Code: code, Message: message} }
func (r Resources) ValidateSource(ctx context.Context, source string) error {
	parsed, err := url.Parse(source)
	if err != nil {
		return forbiddenResource()
	}
	_, err = PublicAddresses(ctx, parsed.Hostname())
	return err
}
func (r Resources) Bitmap(ctx context.Context, source string, icon bool) ([]byte, int, int, error) {
	limit := uimessage.MaxImageDownloadBytes
	if icon {
		limit = uimessage.MaxIconDownloadBytes
	}
	content, err := r.Download(ctx, source, limit)
	if err != nil {
		return nil, 0, 0, err
	}
	encoded, w, h, err := media.NormalizeUIBitmap(content, icon)
	if err != nil {
		code := "invalid_request"
		if errors.Is(err, media.ErrImageDimensions) {
			code = "request_too_large"
		}
		return nil, 0, 0, newError(code, "不支持的静态图片或图片尺寸超限")
	}
	return encoded, w, h, nil
}
func resolveAllowedAddresses(ctx context.Context, host string) ([]netip.Addr, error) {
	normalizedHost := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(host)), ".")
	if normalizedHost == "" || normalizedHost == "localhost" || strings.HasSuffix(normalizedHost, ".localhost") {
		return nil, errors.New("UI resource host is not allowed")
	}

	if addr, err := netip.ParseAddr(normalizedHost); err == nil {
		if err := validateAddress(addr); err != nil {
			return nil, err
		}

		return []netip.Addr{addr.Unmap()}, nil
	}

	ips, err := net.DefaultResolver.LookupIPAddr(ctx, normalizedHost)
	if err != nil {
		return nil, err
	}
	if len(ips) == 0 {
		return nil, errors.New("UI resource host has no address")
	}
	addrs := make([]netip.Addr, 0, len(ips))
	for _, ip := range ips {
		addr, ok := netip.AddrFromSlice(ip.IP)
		if !ok {
			return nil, errors.New("UI resource host has invalid address")
		}
		if err := validateAddress(addr); err != nil {
			return nil, err
		}
		addrs = append(addrs, addr.Unmap())
	}

	return addrs, nil
}

func validateAddress(addr netip.Addr) error {
	addr = addr.Unmap()
	if !addr.IsValid() ||
		addr.IsUnspecified() ||
		addr.IsLoopback() ||
		addr.IsPrivate() ||
		addr.IsLinkLocalUnicast() ||
		addr.IsMulticast() ||
		carrierGradeNATPrefix().Contains(addr) {
		return errors.New("UI resource address is not allowed")
	}

	return nil
}

func carrierGradeNATPrefix() netip.Prefix {
	return netip.MustParsePrefix("100.64.0.0/10")
}
