package oidc

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"app/internal/application/oidcprovider"
	"app/internal/config"
	"app/internal/store"

	"github.com/glebarez/sqlite"
	"github.com/go-jose/go-jose/v3"
	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func TestNotificationNeedsNoReverseCheckAndKeepsDelegationAndCommitBoundaries(t *testing.T) {
	for _, managed := range []bool{false, true} {
		for _, logout := range []bool{false, true} {
			for range 1 {
				t.Run(fmt.Sprintf("managed=%t/logout=%t", managed, logout), func(t *testing.T) {
					db, err := gorm.Open(sqlite.Open("file:"+uuid.NewString()+"?mode=memory&cache=shared"), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
					if err != nil {
						t.Fatal(err)
					}
					pool, _ := db.DB()
					pool.SetMaxOpenConns(1)
					t.Cleanup(func() { pool.Close() })
					if err := db.AutoMigrate(&store.User{}, &store.UserSession{}, &store.OIDCRecord{}, &store.OIDCClientLock{}, &store.OIDCSettings{}, &store.ServiceDelegationSettings{}, &store.ServiceDelegationSenderKey{}, &store.ServiceDelegationOrigin{}, &store.ServiceDelegationTarget{}, &store.ServiceDelegationToken{}, &store.ServiceDelegationProofReplay{}, &store.App{}, &store.Conversation{}, &store.ConversationMember{}); err != nil {
						t.Fatal(err)
					}
					key, _ := rsa.GenerateKey(rand.Reader, 2048)
					hash, _ := bcrypt.GenerateFromPassword([]byte("secret"), bcrypt.MinCost)
					groupID, userID, parentID := uuid.NewString(), uuid.NewString(), uuid.NewString()
					cfg := &config.OIDCConfig{Issuer: "https://chat.example", SigningKeys: []jose.JSONWebKey{{Key: key, KeyID: "op", Algorithm: "RS256", Use: "sig"}}, TokenSecret: strings.Repeat("ab", 32), Clients: []config.OIDCClient{{ID: "docs", RedirectURIs: []string{"https://docs.example/callback"}, Scopes: []string{"openid", "profile", "messages.documents.send"}, ServiceScopes: []string{"identity.sessions.check"}, ClientSecretHash: string(hash)}}}
					service, err := oidcprovider.New(db, cfg)
					if err != nil {
						t.Fatal(err)
					}
					for _, value := range []any{
						&store.User{ID: userID, Email: "notify@example.test", Name: "User", Status: store.UserStatusActive},
						&store.UserSession{ID: parentID, UserID: userID, TokenHash: strings.Repeat("a", 64), CreatedAt: time.Now(), LastSeenAt: time.Now(), ExpiresAt: time.Now().Add(time.Hour)},
						&store.Conversation{ID: groupID, Name: "Group", Kind: store.ConversationKindGroup, Status: store.ConversationStatusActive, PostingPolicy: store.ConversationPostingPolicyOpen},
						&store.ConversationMember{ConversationID: groupID, MemberType: store.ConversationMemberTypeUser, MemberID: userID, Role: "owner"},
					} {
						if err := db.Create(value).Error; err != nil {
							t.Fatal(err)
						}
					}
					router := echo.New()
					sends, published := 0, 0
					deps := oidcprovider.IntegrationDependencies{SendNotification: func(context.Context, *gorm.DB, oidcprovider.NotificationCommand) (oidcprovider.NotificationResult, func(), error) {
						sends++
						return oidcprovider.NotificationResult{MessageID: "message-one", Created: true}, func() { published++ }, nil
					}}
					if managed {
						data, _ := json.Marshal(cfg)
						if err := db.Create(&store.OIDCSettings{ID: 1, Enabled: true, Version: 1, Payload: string(data), UpdatedAt: time.Now()}).Error; err != nil {
							t.Fatal(err)
						}
						RegisterManaged(router, oidcprovider.NewManager(db, cfg.Issuer), authenticator{db, parentID, userID}, deps)
					} else {
						Register(router, service, authenticator{db, parentID, userID}, deps)
					}
					postToken := func(form url.Values) string {
						r := httptest.NewRequest("POST", "/oidc/token", strings.NewReader(form.Encode()))
						r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
						r.SetBasicAuth("docs", "secret")
						w := httptest.NewRecorder()
						router.ServeHTTP(w, r)
						if w.Code != 200 {
							t.Fatalf("token: %d %s", w.Code, w.Body.String())
						}
						var result map[string]any
						if json.Unmarshal(w.Body.Bytes(), &result) != nil {
							t.Fatal("invalid token response")
						}
						return result["access_token"].(string)
					}
					verifier := strings.Repeat("v", 64)
					challenge := sha256.Sum256([]byte(verifier))
					q := url.Values{"client_id": {"docs"}, "redirect_uri": {"https://docs.example/callback"}, "response_type": {"code"}, "scope": {"openid profile messages.documents.send"}, "state": {"random-state-value"}, "nonce": {"random-nonce-value"}, "code_challenge": {base64.RawURLEncoding.EncodeToString(challenge[:])}, "code_challenge_method": {"S256"}}
					r := httptest.NewRequest("GET", "/oidc/authorize?"+q.Encode(), nil)
					r.AddCookie(&http.Cookie{Name: "user_session", Value: "valid"})
					w := httptest.NewRecorder()
					router.ServeHTTP(w, r)
					location, _ := url.Parse(w.Header().Get("Location"))
					if w.Code != 303 || location.Query().Get("code") == "" {
						t.Fatalf("authorize: %d %s", w.Code, w.Body.String())
					}
					user := postToken(url.Values{"grant_type": {"authorization_code"}, "code": {location.Query().Get("code")}, "redirect_uri": {"https://docs.example/callback"}, "code_verifier": {verifier}})
					send := func() *httptest.ResponseRecorder {
						ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
						defer cancel()
						body := fmt.Sprintf(`{"message_type":"document","integration_id":"docs","resource_id":"d1","title":"Supplied title","format":"document","operation_key":"share-01","targets":[{"type":"group","id":%q}]}`, groupID)
						r := httptest.NewRequest("POST", "/integrations/v1/notifications", strings.NewReader(body)).WithContext(ctx)
						r.Header.Set("Authorization", "Bearer "+user)
						w := httptest.NewRecorder()
						router.ServeHTTP(w, r)
						return w
					}
					if logout {
						if err := db.Delete(&store.UserSession{}, "id=?", parentID).Error; err != nil {
							t.Fatal(err)
						}
					}
					result := send()
					status := 200
					if logout {
						status = 401
					}
					if result.Code != status {
						t.Fatalf("notification: %d %s", result.Code, result.Body.String())
					}
					if !logout {
						var rate store.OIDCRecord
						if err := db.First(&rate, "kind = ?", "integration_rate").Error; err != nil || rate.Payload != "1" {
							t.Fatalf("request quota charged more than once: %q %v", rate.Payload, err)
						}
					}
					if logout {
						if sends != 0 || published != 0 {
							t.Fatal("revoked delegation sent a message")
						}
					} else {
						if repeat := send(); repeat.Code != 200 {
							t.Fatalf("retry: %d %s", repeat.Code, repeat.Body.String())
						}
						if sends != 1 || published != 1 {
							t.Fatal("retry duplicated publication")
						}
					}
				})
			}
		}
	}
}
