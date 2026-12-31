package config

import (
	"crypto/rsa"
	"encoding/hex"
	"fmt"
	"net/url"
	"strings"

	"github.com/go-jose/go-jose/v3"
	"golang.org/x/crypto/bcrypt"
)

// OIDC registration is operator controlled. No dynamic registration.
type OIDCConfig struct {
	Issuer      string            `json:"issuer"`
	SigningKeys []jose.JSONWebKey `json:"signing_keys"`
	TokenSecret string            `json:"token_secret"`
	Clients     []OIDCClient      `json:"clients"`
}
type OIDCClient struct {
	InstanceID             string   `json:"client_instance_id"`
	CredentialGeneration   string   `json:"credential_generation"`
	Name                   string   `json:"name"`
	ServiceType            string   `json:"service_type"`
	Disabled               bool     `json:"disabled"`
	Generation             int64    `json:"generation"`
	ID                     string   `json:"client_id"`
	RedirectURIs           []string `json:"redirect_uris"`
	PostLogoutRedirectURIs []string `json:"post_logout_redirect_uris"`
	BackchannelLogoutURI   string   `json:"backchannel_logout_uri"`
	Scopes                 []string `json:"scopes"`
	ServiceScopes          []string `json:"service_scopes"`
	ClientSecretHash       string   `json:"client_secret_hash,omitempty"`
	SecretConfigured       bool     `json:"secret_configured,omitempty"`
}

const (
	OIDCServiceGeneral  = "general"
	OIDCServiceDocument = "document"
	OIDCServiceMeeting  = "meeting"
)

// Registrations without a type remain general; names and IDs never imply a type.
func (c OIDCClient) EffectiveServiceType() string {
	if c.ServiceType == "" {
		return OIDCServiceGeneral
	}
	return c.ServiceType
}
func (c OIDCClient) ValidServiceType() bool {
	switch c.EffectiveServiceType() {
	case OIDCServiceGeneral, OIDCServiceDocument, OIDCServiceMeeting:
		return true
	}
	return false
}

func (c *OIDCConfig) Validate() error {
	if !oidcHTTPS(c.Issuer, true) {
		return fmt.Errorf("OIDC 身份服务地址必须是 HTTPS origin")
	}
	secret, err := hex.DecodeString(c.TokenSecret)
	if err != nil || len(secret) < 32 {
		return fmt.Errorf("OIDC 令牌密钥格式无效")
	}
	if len(c.SigningKeys) == 0 {
		return fmt.Errorf("OIDC 签名密钥尚未初始化")
	}
	kids := map[string]bool{}
	for i, k := range c.SigningKeys {
		if !k.Valid() || k.KeyID == "" || kids[k.KeyID] || k.Algorithm != "RS256" || k.Use != "sig" {
			return fmt.Errorf("OIDC 签名密钥格式无效")
		}
		kids[k.KeyID] = true
		switch v := k.Key.(type) {
		case *rsa.PrivateKey:
			if v.N.BitLen() < 2048 || i != 0 {
				return fmt.Errorf("仅当前签名密钥可包含私钥，RSA 密钥至少需要 2048 位")
			}
		case *rsa.PublicKey:
			if v.N.BitLen() < 2048 || i == 0 {
				return fmt.Errorf("当前签名密钥需要 RSA 私钥")
			}
		default:
			return fmt.Errorf("OIDC 仅支持 RSA 密钥")
		}
	}
	ids := map[string]bool{}
	for _, cl := range c.Clients {
		if !cl.ValidServiceType() {
			return fmt.Errorf("不支持的客户端服务类型：%q", cl.ServiceType)
		}
		if cl.ID == "" || ids[cl.ID] || len(cl.RedirectURIs) == 0 {
			return fmt.Errorf("客户端 ID 和回调地址不能为空，且客户端 ID 不可重复")
		}
		if !oidcHasScope(cl.Scopes, "openid") {
			return fmt.Errorf("用户访问范围必须包含 openid")
		}
		ids[cl.ID] = true
		for _, u := range append(append([]string{}, cl.RedirectURIs...), cl.PostLogoutRedirectURIs...) {
			if !oidcClientURL(u) {
				return fmt.Errorf("回调地址必须是精确的 HTTP 或 HTTPS 地址，不能包含通配符、凭据或片段")
			}
		}
		if cl.BackchannelLogoutURI != "" && !oidcClientURL(cl.BackchannelLogoutURI) {
			return fmt.Errorf("退出通知地址必须是精确的 HTTP 或 HTTPS 地址，不能包含通配符、凭据或片段")
		}
		// Legacy registrations remain visible but cannot authenticate until reset.
		if cl.ClientSecretHash != "" {
			if _, err := bcrypt.Cost([]byte(cl.ClientSecretHash)); err != nil {
				return fmt.Errorf("客户端 Secret 摘要格式无效")
			}
		}
		for _, scope := range cl.Scopes {
			if !oidcUserScopes[scope] {
				return fmt.Errorf("不支持的用户访问范围：%q", scope)
			}
		}
		for _, scope := range cl.ServiceScopes {
			if !oidcServiceScopes[scope] {
				return fmt.Errorf("不支持的服务访问范围：%q", scope)
			}
		}
	}
	return nil
}

var oidcUserScopes = map[string]bool{"openid": true, "profile": true, "email": true, "directory.users.read": true, "directory.groups.read": true, "messages.documents.send": true, "messages.notifications.send": true}
var oidcServiceScopes = map[string]bool{"identity.sessions.check": true, "directory.memberships.check": true, "directory.projects.check": true, "directory.relationships.check": true, "notifications.events.send": true}

func oidcHTTPS(raw string, origin bool) bool {
	u, e := url.Parse(raw)
	return e == nil && u.Scheme == "https" && u.Host != "" && u.User == nil && u.Fragment == "" && !u.ForceQuery && (!origin || (u.Path == "" && u.RawQuery == ""))
}

func oidcClientURL(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Hostname() != "" && u.User == nil && !strings.ContainsAny(raw, "*#") && !u.ForceQuery
}

func oidcHasScope(scopes []string, scope string) bool {
	for _, s := range scopes {
		if s == scope {
			return true
		}
	}
	return false
}
