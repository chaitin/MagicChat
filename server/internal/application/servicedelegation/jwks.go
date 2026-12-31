package servicedelegation

import (
	"context"
	"crypto"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"app/internal/config"
	"app/internal/store"
	"github.com/go-jose/go-jose/v3"
	"gorm.io/gorm"
)

const jwksFreshness = 2 * time.Minute
const jwksMaxBytes = 32 * 1024

const SenderJWKSPath = "/.well-known/magicchat-delegation-jwks.json"

// Only an unambiguous, operator-registered HTTPS callback origin establishes
// this trust. A request body or proof header can never select the key endpoint.
func SenderJWKSURL(c config.OIDCClient) (string, error) {
	var origin string
	for _, raw := range c.RedirectURIs {
		u, err := url.Parse(raw)
		if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Fragment != "" {
			return "", errors.New("委托来源需要同一 HTTPS 来源的回调地址，以自动发现公钥")
		}
		host := strings.ToLower(u.Hostname())
		if address, err := netip.ParseAddr(host); err == nil {
			host = address.Unmap().String()
		}
		port := u.Port()
		if port != "" {
			number, err := strconv.Atoi(port)
			if err != nil || number < 1 || number > 65535 {
				return "", errors.New("委托来源回调端口无效")
			}
			port = strconv.Itoa(number)
		}
		if port != "" && port != "443" {
			host = net.JoinHostPort(host, port)
		} else if strings.Contains(host, ":") {
			host = "[" + host + "]"
		}
		current := "https://" + host
		if origin != "" && origin != current {
			return "", errors.New("委托来源的回调地址必须属于同一 HTTPS 来源")
		}
		origin = current
	}
	if origin == "" {
		return "", errors.New("委托来源尚未配置 HTTPS 回调地址")
	}
	destination := origin + SenderJWKSPath
	if _, err := parseJWKSURL(destination); err != nil {
		return "", err
	}
	return destination, nil
}

// One endpoint publishes one client's keys. Sharing it would let whichever
// client syncs first permanently claim the other client's public keys.
// Only approved instances participate; recreated login clients cannot claim keys.
func ValidateSenderJWKSURLs(clients []config.OIDCClient, senders []Sender, instances map[string]string) error {
	owners := map[string]string{}
	for _, sender := range senders {
		c, ok := clientByID(clients, sender.ClientID)
		if !ok || instances[c.ID] != c.InstanceID {
			continue
		}
		endpoint, err := SenderJWKSURL(c)
		if err != nil {
			continue
		} // Enable-time validation handles invalid origins.
		if owner, exists := owners[endpoint]; exists && owner != c.ID {
			return invalid(fmt.Sprintf("委托来源 %s 与 %s 共享公钥端点，请使用不同的 HTTPS 来源", owner, c.ID))
		}
		owners[endpoint] = c.ID
	}
	return nil
}

// OIDC edits must reject conflicts introduced by the edited sender, while
// allowing unrelated login configuration to be repaired during migration.
func ValidateSenderJWKSChange(clients []config.OIDCClient, cfg Settings, before, after config.OIDCClient) error {
	if !registeredSource(cfg, after.ID) || cfg.Instances[after.ID] != after.InstanceID {
		return nil
	}
	oldURL, _ := SenderJWKSURL(before)
	newURL, err := SenderJWKSURL(after)
	if after.Disabled || after.ClientSecretHash == "" {
		return nil
	}
	if err != nil {
		if cfg.Config.Enabled && after.InstanceID != "" && cfg.Instances[after.ID] == after.InstanceID {
			return invalid(err.Error())
		}
		return nil
	}
	if oldURL == newURL && !before.Disabled && before.ClientSecretHash != "" {
		return nil
	}
	for _, sender := range cfg.Config.Senders {
		if sender.ClientID == after.ID {
			continue
		}
		other, ok := clientByID(clients, sender.ClientID)
		if !ok || cfg.Instances[other.ID] != other.InstanceID {
			continue
		}
		otherURL, err := SenderJWKSURL(other)
		if err == nil && otherURL == newURL {
			return invalid(fmt.Sprintf("委托来源 %s 与 %s 共享公钥端点，请使用不同的 HTTPS 来源", other.ID, after.ID))
		}
	}
	return nil
}

// Persist a fence even if the administrator later restores the previous URL.
// Both old snapshots and requests started before the edit stay unusable.
func InvalidateSenderJWKSOnCallbackChange(db *gorm.DB, before, after config.OIDCClient) error {
	oldURL, _ := SenderJWKSURL(before)
	newURL, _ := SenderJWKSURL(after)
	if oldURL == newURL {
		return nil
	}
	row, cfg, err := ReadSettings(db, "UPDATE")
	if err != nil {
		return err
	}
	_, hasSnapshot := cfg.JWKSSnapshots[after.ID]
	if !registeredSource(cfg, after.ID) && !hasSnapshot {
		return nil
	}
	delete(cfg.JWKSSnapshots, after.ID)
	return writeSettingsFields(db, row, map[string]any{"jwks_snapshots": cfg.JWKSSnapshots})
}

type jwksSnapshot struct {
	URL, Instance, CredentialGeneration string
	SyncedAt, ValidUntil                time.Time
}

func (s jwksSnapshot) matches(c config.OIDCClient) bool {
	url, err := SenderJWKSURL(c)
	return err == nil && s.URL == url && s.Instance == c.InstanceID && s.CredentialGeneration == c.CredentialGeneration
}

type JWKSStatus struct {
	SyncedAt   *time.Time `json:"synced_at,omitempty"`
	ValidUntil *time.Time `json:"valid_until,omitempty"`
	URL        string     `json:"url,omitempty"`
	ActiveKeys int64      `json:"active_keys"`
}

func (cfg Settings) senderKeyDeadline(c config.OIDCClient, now time.Time) (time.Time, bool) {
	if cfg.Instances[c.ID] != c.InstanceID {
		return time.Time{}, false
	}
	for _, sender := range cfg.Config.Senders {
		if sender.ClientID != c.ID {
			continue
		}
		snapshot := cfg.JWKSSnapshots[c.ID]
		return snapshot.ValidUntil, snapshot.matches(c) && snapshot.ValidUntil.After(now)
	}
	return time.Time{}, false
}

type JWKSJob struct {
	ClientID, URL                  string
	instance, credentialGeneration string
	version                        int64
	previous                       jwksSnapshot
}

func (job JWKSJob) SnapshotValidUntil() time.Time { return job.previous.ValidUntil }

func PlanJWKSSync(db *gorm.DB, clients []config.OIDCClient) ([]JWKSJob, error) {
	row, cfg, err := ReadSettings(db, "")
	if err != nil {
		return nil, err
	}
	if cfg.AccessModel != RegisteredClientsAccessModel {
		return nil, nil
	}
	if err := ValidateSenderJWKSURLs(clients, cfg.Config.Senders, cfg.Instances); err != nil {
		return nil, err
	}
	var jobs []JWKSJob
	now := time.Now().UTC()
	for _, sender := range cfg.Config.Senders {
		c, ok := clientByID(clients, sender.ClientID)
		url, urlErr := SenderJWKSURL(c)
		if !ok || urlErr != nil || cfg.Instances[c.ID] != c.InstanceID {
			continue
		}
		prev := cfg.JWKSSnapshots[c.ID]
		if prev.matches(c) && now.Before(prev.SyncedAt.Add(25*time.Second)) {
			continue
		}
		jobs = append(jobs, JWKSJob{c.ID, url, c.InstanceID, c.CredentialGeneration, row.Version, prev})
	}
	// Live snapshots have a deadline; expired/never-synced endpoints must not
	// repeatedly take priority over services whose usable trust is about to expire.
	slices.SortStableFunc(jobs, func(a, b JWKSJob) int {
		aliveA, aliveB := a.previous.ValidUntil.After(now), b.previous.ValidUntil.After(now)
		if aliveA != aliveB {
			if aliveA {
				return -1
			}
			return 1
		}
		return a.previous.ValidUntil.Compare(b.previous.ValidUntil)
	})
	return jobs, nil
}

// ApplyJWKS runs under the caller's OIDC configuration lock, after fetching
// outside any transaction. Concurrent replicas cannot overwrite a newer snapshot.
func ApplyJWKS(db *gorm.DB, clients []config.OIDCClient, job JWKSJob, jkts []string, fetchedAt time.Time) error {
	c, ok := clientByID(clients, job.ClientID)
	if !ok || c.InstanceID != job.instance || c.CredentialGeneration != job.credentialGeneration {
		return nil
	}
	row, cfg, err := ReadSettings(db, "UPDATE")
	if err != nil {
		return err
	}
	if cfg.AccessModel != RegisteredClientsAccessModel {
		return nil
	}
	if err := ValidateSenderJWKSURLs(clients, cfg.Config.Senders, cfg.Instances); err != nil {
		return err
	}
	currentURL, urlErr := SenderJWKSURL(c)
	found := false
	for _, sender := range cfg.Config.Senders {
		if sender.ClientID == c.ID {
			found = true
		}
	}
	if row.Version != job.version || !found || urlErr != nil || currentURL != job.URL || cfg.Instances[c.ID] != c.InstanceID || cfg.JWKSSnapshots[c.ID] != job.previous {
		return nil
	}
	if len(jkts) > 16 || !set(jkts, jktValid) || !fetchedAt.Add(jwksFreshness).After(time.Now()) {
		return errors.New("invalid JWKS snapshot")
	}
	var known []store.ServiceDelegationSenderKey
	q := db.Where("owner_instance = ? AND active = ?", c.InstanceID, true)
	if len(jkts) > 0 {
		q = q.Or("jkt IN ?", jkts)
	}
	if err := q.Find(&known).Error; err != nil {
		return err
	}
	byJKT := make(map[string]store.ServiceDelegationSenderKey, len(known))
	for _, k := range known {
		byJKT[k.JKT] = k
	}
	accepted := map[string]bool{}
	for _, jkt := range jkts {
		k, exists := byJKT[jkt]
		if exists && (!k.Active || k.OwnerInstance != c.InstanceID || k.CredentialGeneration != c.CredentialGeneration) {
			continue // The published set cannot reactivate or transfer a key.
		}
		if !exists {
			k = store.ServiceDelegationSenderKey{JKT: jkt, OwnerInstance: c.InstanceID, CredentialGeneration: c.CredentialGeneration, Active: true, CreatedAt: fetchedAt}
			if err := db.Create(&k).Error; err != nil {
				return err
			}
		}
		accepted[jkt] = true
	}
	for _, k := range known {
		if k.OwnerInstance == c.InstanceID && k.Active && !accepted[k.JKT] {
			if err := db.Model(&k).Updates(map[string]any{"active": false, "retired_at": fetchedAt}).Error; err != nil {
				return err
			}
		}
	}
	if cfg.JWKSSnapshots == nil {
		cfg.JWKSSnapshots = map[string]jwksSnapshot{}
	}
	cfg.JWKSSnapshots[c.ID] = jwksSnapshot{job.URL, c.InstanceID, c.CredentialGeneration, fetchedAt, fetchedAt.Add(jwksFreshness)}
	data, err := json.Marshal(cfg)
	if err != nil {
		return err
	}
	// Syncing a key set does not invalidate an administrator's policy draft.
	return db.Model(&row).Update("payload", string(data)).Error
}

func parseJWKSURL(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || len(raw) > 2048 || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Opaque != "" || strings.ContainsAny(raw, "?#*\\") {
		return nil, errors.New("invalid HTTPS JWKS URL")
	}
	if port := u.Port(); port != "" {
		n, err := strconv.Atoi(port)
		if err != nil || n < 1 || n > 65535 {
			return nil, errors.New("invalid JWKS port")
		}
	}
	return u, nil
}

var (
	jwksCGNAT      = netip.MustParsePrefix("100.64.0.0/10")
	jwksIPv6Global = netip.MustParsePrefix("2000::/3")
	jwks6to4       = netip.MustParsePrefix("2002::/16")
	jwksIETF6      = netip.MustParsePrefix("2001::/23")
)

func allowJWKSAddress(addr netip.Addr) bool {
	addr = addr.Unmap()
	if !addr.IsGlobalUnicast() || addr.Zone() != "" || jwksCGNAT.Contains(addr) {
		return false
	}
	// Registered services may live on private networks; metadata, loopback,
	// link-local and multicast endpoints remain excluded.
	if addr.IsPrivate() {
		return true
	}
	return addr.Is4() || jwksIPv6Global.Contains(addr) && !jwks6to4.Contains(addr) && !jwksIETF6.Contains(addr)
}

// FetchJWKS reads only the configured endpoint with ordinary TLS verification.
// Dial the checked addresses directly so DNS cannot change between validation and use.
func FetchJWKS(ctx context.Context, rawURL string) ([]string, error) {
	u, err := parseJWKSURL(rawURL)
	if err != nil {
		return nil, err
	}
	transport := &http.Transport{
		MaxResponseHeaderBytes: 16 * 1024,
		DisableKeepAlives:      true,
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(address)
			if err != nil {
				return nil, err
			}
			addrs, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
			if err != nil || len(addrs) == 0 || len(addrs) > 16 {
				return nil, errors.New("JWKS host resolution failed")
			}
			for _, addr := range addrs {
				if !allowJWKSAddress(addr) {
					return nil, errors.New("JWKS address is not allowed")
				}
			}
			for _, addr := range addrs {
				d := net.Dialer{Timeout: time.Second}
				conn, err := d.DialContext(ctx, network, net.JoinHostPort(addr.String(), port))
				if err == nil {
					return conn, nil
				}
			}
			return nil, errors.New("JWKS host is unavailable")
		},
	}
	defer transport.CloseIdleConnections()
	return fetchSenderJWKS(ctx, u.String(), &http.Client{Transport: transport})
}

func fetchSenderJWKS(ctx context.Context, rawURL string, client *http.Client) ([]string, error) {
	// Bound requests independently of the injected transport used in tests.
	bounded := *client
	bounded.Timeout = 3 * time.Second
	bounded.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	bounded.Jar = nil
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/jwk-set+json, application/json")
	resp, err := bounded.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, errors.New("JWKS endpoint did not return HTTP 200")
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, jwksMaxBytes+1))
	if err != nil || len(data) > jwksMaxBytes {
		return nil, errors.New("invalid JWKS response size")
	}
	return parseSenderJWKS(data)
}

func parseSenderJWKS(data []byte) ([]string, error) {
	var set struct {
		Keys []json.RawMessage `json:"keys"`
	}
	if err := StrictJSON(data, &set); err != nil || set.Keys == nil || len(set.Keys) > 16 {
		return nil, errors.New("expected a JWKS with at most 16 public signing keys")
	}
	result := make([]string, 0, len(set.Keys))
	seen := map[string]bool{}
	for _, raw := range set.Keys {
		key, err := publicSenderJWKSKey(raw)
		if err != nil || key.Use != "" && key.Use != "sig" || key.Algorithm != "" && key.Algorithm != "ES256" {
			return nil, errors.New("JWKS must contain only public P-256 signing keys")
		}
		digest, err := key.Thumbprint(crypto.SHA256)
		if err != nil {
			return nil, err
		}
		jkt := base64.RawURLEncoding.EncodeToString(digest)
		if seen[jkt] {
			return nil, errors.New("duplicate JWKS thumbprint")
		}
		seen[jkt] = true
		result = append(result, jkt)
	}
	return result, nil
}

// JWKS verification metadata is separate from the more restrictive JWK carried
// inside a DPoP proof. Never allow signing/private operations in a public set.
func publicSenderJWKSKey(raw json.RawMessage) (jose.JSONWebKey, error) {
	var fields map[string]json.RawMessage
	if err := StrictJSON(raw, &fields); err != nil {
		return jose.JSONWebKey{}, err
	}
	if operations, present := fields["key_ops"]; present {
		var ops []string
		if err := json.Unmarshal(operations, &ops); err != nil || len(ops) != 1 || ops[0] != "verify" {
			return jose.JSONWebKey{}, errors.New("public JWKS key_ops must be [verify]")
		}
		delete(fields, "key_ops")
	}
	material, err := json.Marshal(fields)
	if err != nil {
		return jose.JSONWebKey{}, err
	}
	return publicProofKey(material)
}
