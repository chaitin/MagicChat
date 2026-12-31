package account

import (
	"context"
	"testing"
	"time"
)

func TestDocumentBrowserSessionSurvivesRotationAndRevokesWithParent(t *testing.T) {
	db := openAccountTestDB(t)
	if err := db.Exec("PRAGMA foreign_keys=ON").Error; err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	insertAccountTestUser(t, db, "documents@example.test", "password", now)
	service := NewService(Dependencies{DB: db, Now: func() time.Time { return now }})
	ctx := context.Background()
	login, err := service.Login(ctx, LoginCommand{Email: "documents@example.test", Password: "password"})
	if err != nil {
		t.Fatal(err)
	}
	native, err := service.BeginNativeSession(ctx, login.Session.Token)
	if err != nil {
		t.Fatal(err)
	}
	parent, err := service.AuthenticateSession(ctx, native.Token)
	if err != nil {
		t.Fatal(err)
	}
	browser, err := service.CreateDocumentBrowserSession(ctx, parent.ID)
	if err != nil {
		t.Fatal(err)
	}
	child, err := service.AuthenticateSession(ctx, browser.Token)
	if err != nil || child.ID == parent.ID {
		t.Fatalf("browser session: %#v %v", child, err)
	}
	if _, err := service.CreateDocumentBrowserSession(ctx, child.ID); ErrorCodeOf(err) != CodeUnauthorized {
		t.Fatal("nested browser session allowed")
	}
	now = now.Add(50 * time.Minute)
	next, err := service.RefreshNativeSession(ctx, native.RefreshToken)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.AuthenticateSession(ctx, browser.Token); err != nil {
		t.Fatal("native rotation invalidated editor", err)
	}
	now = now.Add(20 * time.Minute)
	if _, err := service.AuthenticateSession(ctx, browser.Token); err != nil {
		t.Fatal("editor expired with old native access token", err)
	}
	if err := service.RevokeNativeSession(ctx, next.RefreshToken); err != nil {
		t.Fatal(err)
	}
	if _, err := service.AuthenticateSession(ctx, browser.Token); ErrorCodeOf(err) != CodeUnauthorized {
		t.Fatalf("browser remained after parent revoke: %v", err)
	}
}
