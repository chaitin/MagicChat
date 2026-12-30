package client

import "net/http"

const (
	MobileSessionCapabilityHeader  = "X-MagicChat-Native-Session"
	legacySessionHeader            = "X-Dianbao-Mobile-Session"
	MobileSessionCapabilityVersion = "2"
)

// supportsMobileSessionResponse restricts the token-bearing response to a
// supported native-client capability request. Browser requests carry Origin
// and must continue receiving the user-only response.
func supportsMobileSessionResponse(r *http.Request) bool {
	capabilityValues := r.Header.Values(MobileSessionCapabilityHeader)
	// 兼容尚未升级的原生客户端；混用新旧头或重复声明都不返回凭据。
	legacy := r.Header.Values(legacySessionHeader)
	if len(capabilityValues) == 0 {
		capabilityValues = legacy
	} else if len(legacy) != 0 {
		return false
	}
	return len(capabilityValues) == 1 && capabilityValues[0] == MobileSessionCapabilityVersion && len(r.Header.Values("Origin")) == 0
}
