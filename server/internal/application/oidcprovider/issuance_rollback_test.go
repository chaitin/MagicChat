package oidcprovider

import (
	"errors"
	"net/url"
	"testing"

	"app/internal/store"

	"gorm.io/gorm"
)

func TestFailedIssuanceRetainsPKCEForRetry(t *testing.T) {
	for _, kind := range []string{"access", "refresh"} {
		t.Run(kind, func(t *testing.T) {
			f := setup(t)
			code := f.code(t)
			callbackName := "test:fail_token_insert"
			if err := f.db.Callback().Create().Before("gorm:create").Register(callbackName, func(tx *gorm.DB) {
				if row, ok := tx.Statement.Dest.(*store.OIDCRecord); ok && row.Kind == kind {
					tx.AddError(errors.New("injected token storage failure"))
				}
			}); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = f.db.Callback().Create().Remove(callbackName) })
			request := func() url.Values {
				return url.Values{"grant_type": {"authorization_code"}, "code": {code}, "redirect_uri": {"https://docs.example/callback"}, "code_verifier": {verifier}}
			}
			rec := f.post(t, "/oidc/token", request())
			if rec.Code != 500 {
				t.Fatalf("injected issuance failure: %d %s", rec.Code, rec.Body.String())
			}
			if err := f.db.Callback().Create().Remove(callbackName); err != nil {
				t.Fatal(err)
			}
			for _, rowKind := range []string{"code", "pkce", "openid"} {
				var count int64
				if err := f.db.Model(&store.OIDCRecord{}).Where("kind = ? AND active = ?", rowKind, true).Count(&count).Error; err != nil || count != 1 {
					t.Errorf("failed issuance lost %s record: count=%d err=%v", rowKind, count, err)
				}
			}
			var partial int64
			f.db.Model(&store.OIDCRecord{}).Where("kind IN ?", []string{"access", "refresh"}).Count(&partial)
			if partial != 0 {
				t.Fatal("failed issuance retained partial tokens")
			}
			issued := f.exchange(t, code)
			verifyIssuedIDToken(t, f, issued["id_token"].(string))
			var pkce int64
			f.db.Model(&store.OIDCRecord{}).Where("kind = ?", "pkce").Count(&pkce)
			if pkce != 0 {
				t.Fatal("successful retry did not consume PKCE")
			}
			if rec := f.post(t, "/oidc/token", request()); rec.Code == 200 {
				t.Fatal("successful retry allowed code replay")
			}
			if rec := f.userinfo(issued["access_token"].(string)); rec.Code != 401 {
				t.Fatal("code replay revocation was rolled back")
			}
		})
	}
}
