package servicedelegation

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"app/internal/config"
	"app/internal/store"
	"github.com/glebarez/sqlite"
	"github.com/go-jose/go-jose/v3"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

func TestSenderJWKSDiscovery(t *testing.T) {
	for _, tc := range []struct {
		urls []string
		want string
	}{
		{[]string{"https://docs.example/studio/auth/callback"}, "https://docs.example" + SenderJWKSPath},
		{[]string{"https://DOCS.example:443/a", "https://docs.example/b"}, "https://docs.example" + SenderJWKSPath},
		{[]string{"https://DOCS.example:00443/a", "https://docs.example/b"}, "https://docs.example" + SenderJWKSPath},
		{[]string{"https://docs.example:08443/a", "https://docs.example:8443/b"}, "https://docs.example:8443" + SenderJWKSPath},
		{[]string{"https://[2001:db8::1]:00443/a", "https://[2001:db8::1]/b"}, "https://[2001:db8::1]" + SenderJWKSPath},
		{[]string{"https://[2001:0DB8:0000:0000:0000:0000:0000:0001]/a", "https://[2001:db8::1]/b"}, "https://[2001:db8::1]" + SenderJWKSPath},
		{[]string{"https://[2001:db8:0:1:0:0:0:1]:08443/a", "https://[2001:db8:0:1::1]:8443/b"}, "https://[2001:db8:0:1::1]:8443" + SenderJWKSPath},
		{[]string{"https://[::ffff:10.10.4.141]/a", "https://10.10.4.141/b"}, "https://10.10.4.141" + SenderJWKSPath},
		{[]string{"https://docs.example:00000/a"}, ""},
		{[]string{"https://docs.example:65536/a"}, ""},
		{[]string{"https://10.10.4.141:18084/studio/auth/callback"}, "https://10.10.4.141:18084" + SenderJWKSPath},
		{[]string{"https://[2001:db8::1]:8443/callback"}, "https://[2001:db8::1]:8443" + SenderJWKSPath},
		{nil, ""}, {[]string{"http://docs.example/a"}, ""},
		{[]string{"https://docs.example/a", "https://other.example/b"}, ""},
		{[]string{"https://docs.example/a", "https://docs.example:8443/b"}, ""},
		{[]string{"https://user@docs.example/a"}, ""},
	} {
		got, err := SenderJWKSURL(config.OIDCClient{RedirectURIs: tc.urls})
		if got != tc.want || (err != nil) != (tc.want == "") {
			t.Fatalf("%v: %q %v", tc.urls, got, err)
		}
	}
	var input Config
	if StrictJSON([]byte(`{"senders":[{"client_id":"docs","dpop_jkts":[]}]}`), &input) == nil {
		t.Fatal("manual registration still accepted")
	}
	if StrictJSON([]byte(`{"senders":[{"client_id":"docs","jwks_url":"https://attacker.test"}]}`), &input) == nil {
		t.Fatal("caller-controlled JWKS accepted")
	}
}

func TestSenderJWKSParsing(t *testing.T) {
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	public, _ := json.Marshal(jose.JSONWebKey{Key: &key.PublicKey, Algorithm: "ES256", Use: "sig"})
	private, _ := json.Marshal(jose.JSONWebKey{Key: key})
	valid := []byte(`{"keys":[` + string(public) + `]}`)
	keys, err := parseSenderJWKS(valid)
	if err != nil || len(keys) != 1 || !jktValid(keys[0]) {
		t.Fatalf("valid public key: %v", err)
	}
	for _, raw := range []string{
		`{}`, `{"keys":null}`, `{"keys":[],"keys":[]}`, `{"keys":[]} {}`,
		`{"keys":[` + string(private) + `]}`, `{"keys":[` + string(public) + `,` + string(public) + `]}`,
		strings.Replace(string(valid), `"ES256"`, `"RS256"`, 1),
		strings.Replace(string(valid), `"sig"`, `"enc"`, 1),
		`{"keys":[{"kty":"oct","k":"secret"}]}`,
	} {
		if _, err := parseSenderJWKS([]byte(raw)); err == nil {
			t.Fatalf("accepted %s", raw)
		}
	}
	if keys, err := parseSenderJWKS([]byte(`{"keys":[]}`)); err != nil || len(keys) != 0 {
		t.Fatal("empty key set must support withdrawing all keys")
	}
	var material map[string]json.RawMessage
	if err := json.Unmarshal(public, &material); err != nil {
		t.Fatal(err)
	}
	material["key_ops"] = json.RawMessage(`["verify"]`)
	withMetadata, _ := json.Marshal(material)
	withOperations := []byte(`{"keys":[` + string(withMetadata) + `]}`)
	if got, err := parseSenderJWKS(withOperations); err != nil || len(got) != 1 || got[0] != keys[0] {
		t.Fatalf("standard verification metadata rejected or changed thumbprint: %v %v", got, err)
	}
	if _, err := publicProofKey(withMetadata); err == nil {
		t.Fatal("JWKS metadata relaxed the embedded DPoP JWK parser")
	}
	for _, operations := range []string{`null`, `[]`, `["sign"]`, `["verify","sign"]`, `["verify","verify"]`, `["encrypt"]`, `"verify"`, `[1]`} {
		material["key_ops"] = json.RawMessage(operations)
		raw, _ := json.Marshal(material)
		if _, err := parseSenderJWKS([]byte(`{"keys":[` + string(raw) + `]}`)); err == nil {
			t.Fatalf("invalid key_ops accepted: %s", operations)
		}
	}
}

func TestSenderJWKSRejectsSharedCallbackOrigins(t *testing.T) {
	db, clients := jwksDB(t)
	other := clients[0]
	other.ID, other.InstanceID = "other", "other-instance"
	other.RedirectURIs = []string{"https://DOCS.test:00443/different/callback"}
	clients = append(clients, other)
	input := Config{Senders: []Sender{{ClientID: "source"}, {ClientID: "other"}}}
	if err := db.Transaction(func(tx *gorm.DB) error { return SaveSettings(tx, clients, 2, input, nil) }); err == nil {
		t.Fatal("two senders could claim the same JWKS URL")
	}
	_, cfg, err := ReadSettings(db, "")
	if err != nil || len(cfg.Config.Senders) != 1 {
		t.Fatal("failed registration changed sender configuration")
	}
	other.RedirectURIs = []string{"https://other.test/callback"}
	clients[1] = other
	if err := db.Transaction(func(tx *gorm.DB) error { return SaveSettings(tx, clients, 2, input, nil) }); err != nil {
		t.Fatal(err)
	}
	jobs, err := PlanJWKSSync(db, clients)
	if err != nil || len(jobs) != 2 {
		t.Fatalf("independent senders were not eligible: %v", err)
	}
	// A callback change during a request cannot reintroduce shared ownership.
	clients[1].RedirectURIs = clients[0].RedirectURIs
	if _, err := PlanJWKSSync(db, clients); err == nil {
		t.Fatal("conflicting stored callbacks were scheduled")
	}
	if err := db.Transaction(func(tx *gorm.DB) error {
		return ApplyJWKS(tx, clients, jobs[0], []string{base64.RawURLEncoding.EncodeToString([]byte(strings.Repeat("a", 32)))}, time.Now())
	}); err == nil {
		t.Fatal("pending refresh claimed a key after callback conflict")
	}
}

func TestSenderJWKSRejectsEquivalentIPOrigins(t *testing.T) {
	for _, origins := range [][2]string{
		{"https://[2001:db8::1]", "https://[2001:0db8:0:0:0:0:0:1]:00443"},
		{"https://10.10.4.141:8443", "https://[::ffff:a0a:48d]:08443"},
	} {
		db, clients := jwksDB(t)
		clients[0].RedirectURIs = []string{origins[0] + "/callback"}
		other := clients[0]
		other.ID, other.InstanceID = "other", "other-instance"
		other.RedirectURIs = []string{origins[1] + "/other-callback"}
		clients = append(clients, other)
		input := Config{Senders: []Sender{{ClientID: "source"}, {ClientID: "other"}}}
		if err := db.Transaction(func(tx *gorm.DB) error { return SaveSettings(tx, clients, 2, input, nil) }); err == nil {
			t.Fatal("equivalent IP literals bypassed shared endpoint validation")
		}
	}
}

func TestSenderJWKSPlansLiveSnapshotsByExpiryBeforeFailedEndpoints(t *testing.T) {
	db, clients := jwksDB(t)
	input := Config{Senders: []Sender{{ClientID: "source"}}}
	for i := 0; i < 3; i++ {
		c := clients[0]
		c.ID = fmt.Sprintf("client-%d", i)
		c.InstanceID = c.ID + "-instance"
		c.RedirectURIs = []string{"https://" + c.ID + ".test/callback"}
		clients = append(clients, c)
		input.Senders = append(input.Senders, Sender{ClientID: c.ID})
	}
	if err := db.Transaction(func(tx *gorm.DB) error { return SaveSettings(tx, clients, 2, input, nil) }); err != nil {
		t.Fatal(err)
	}
	row, cfg, err := ReadSettings(db, "")
	if err != nil {
		t.Fatal(err)
	}
	cfg.JWKSSnapshots = map[string]jwksSnapshot{}
	now := time.Now().UTC()
	// source has never succeeded, client-0 has expired; client-2 expires first.
	for i, remaining := range []time.Duration{-time.Second, 60 * time.Second, 10 * time.Second} {
		c := clients[i+1]
		u, _ := SenderJWKSURL(c)
		cfg.JWKSSnapshots[c.ID] = jwksSnapshot{u, c.InstanceID, c.CredentialGeneration, now.Add(-time.Minute), now.Add(remaining)}
	}
	data, _ := json.Marshal(cfg)
	if err := db.Model(&row).Update("payload", string(data)).Error; err != nil {
		t.Fatal(err)
	}
	jobs, err := PlanJWKSSync(db, clients)
	if err != nil || len(jobs) != 4 {
		t.Fatalf("plan: %v %v", jobs, err)
	}
	if jobs[0].ClientID != "client-2" || jobs[1].ClientID != "client-1" {
		t.Fatalf("live snapshots lost expiry priority: %v", jobs)
	}
}

func TestSenderJWKSAddressPolicy(t *testing.T) {
	for _, address := range []string{"127.0.0.1", "::1", "169.254.169.254", "fe80::1", "0.0.0.0", "224.0.0.1", "100.100.100.200", "64:ff9b::a9fe:a9fe", "2002:a9fe:a9fe::1"} {
		if allowJWKSAddress(netip.MustParseAddr(address)) {
			t.Fatalf("allowed protected address %s", address)
		}
	}
	for _, address := range []string{"10.10.4.141", "192.168.1.2", "172.16.2.3", "8.8.8.8", "2606:4700:4700::1111", "fd00::1"} {
		if !allowJWKSAddress(netip.MustParseAddr(address)) {
			t.Fatalf("rejected service address %s", address)
		}
	}
	for _, raw := range []string{"http://example.test/key", "https://user:secret@example.test/key", "https://example.test/key#x", "https://example.test/key?url=x", "https://example.test:0/key", "https://example.test:65536/key"} {
		if _, err := parseJWKSURL(raw); err == nil {
			t.Fatalf("accepted %s", raw)
		}
	}
	for _, raw := range []string{"https://127.0.0.1:1/keys", "https://169.254.169.254/keys"} {
		if _, err := FetchJWKS(context.Background(), raw); err == nil {
			t.Fatal("protected network fetch succeeded")
		}
	}
}

func TestSenderJWKSTransport(t *testing.T) {
	var called, redirected atomic.Bool
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called.Store(true)
		if r.Method != "GET" || r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
			t.Error("public key request carried credentials")
		}
		switch r.URL.Path {
		case "/keys":
			w.Write([]byte(`{"keys":[]}`))
		case "/large":
			w.Write([]byte(strings.Repeat("x", jwksMaxBytes+1)))
		case "/missing":
			w.WriteHeader(404)
		case "/redirect":
			http.Redirect(w, r, "/redirected", 302)
		case "/redirected":
			redirected.Store(true)
			w.Write([]byte(`{"keys":[]}`))
		}
	}))
	defer server.Close()
	// The ordinary client rejects this self-signed endpoint. Test-only trust
	// in the fixture's CA then exercises the exact bounded fetch/parsing path.
	if _, err := fetchSenderJWKS(context.Background(), server.URL+"/keys", &http.Client{}); err == nil {
		t.Fatal("untrusted TLS certificate accepted")
	}
	for _, path := range []string{"/keys", "/large", "/missing", "/redirect"} {
		_, err := fetchSenderJWKS(context.Background(), server.URL+path, server.Client())
		if (err == nil) != (path == "/keys") {
			t.Fatalf("%s: %v", path, err)
		}
	}
	if !called.Load() || redirected.Load() {
		t.Fatal("HTTP redirect was followed")
	}
}

func jwksDB(t *testing.T) (*gorm.DB, []config.OIDCClient) {
	t.Helper()
	db, err := gorm.Open(sqlite.Open("file:"+uuid.NewString()+"?mode=memory&cache=shared"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err = db.AutoMigrate(&store.ServiceDelegationSettings{}, &store.ServiceDelegationSenderKey{}); err != nil {
		t.Fatal(err)
	}
	clients := []config.OIDCClient{{ID: "source", InstanceID: "instance", CredentialGeneration: "credential", ClientSecretHash: "hash", RedirectURIs: []string{"https://docs.test/callback"}}}
	err = db.Transaction(func(tx *gorm.DB) error {
		return SaveSettings(tx, clients, 1, Config{Senders: []Sender{{ClientID: "source"}}}, nil)
	})
	if err != nil {
		t.Fatal(err)
	}
	return db, clients
}

func ageJWKSSnapshot(t *testing.T, db *gorm.DB, expired bool) {
	t.Helper()
	row, cfg, err := ReadSettings(db, "")
	if err != nil {
		t.Fatal(err)
	}
	snapshot := cfg.JWKSSnapshots["source"]
	snapshot.SyncedAt = time.Now().UTC().Add(-time.Minute)
	if expired {
		snapshot.ValidUntil = time.Now().UTC().Add(-time.Second)
	}
	cfg.JWKSSnapshots["source"] = snapshot
	data, _ := json.Marshal(cfg)
	if err := db.Model(&row).Update("payload", string(data)).Error; err != nil {
		t.Fatal(err)
	}
}

func TestSenderJWKSSyncLifecycle(t *testing.T) {
	db, clients := jwksDB(t)
	first := base64.RawURLEncoding.EncodeToString([]byte(strings.Repeat("a", 32)))
	second := base64.RawURLEncoding.EncodeToString([]byte(strings.Repeat("b", 32)))
	jobs, err := PlanJWKSSync(db, clients)
	if err != nil || len(jobs) != 1 {
		t.Fatalf("plan: %v %v", jobs, err)
	}
	apply := func(job JWKSJob, keys []string) {
		t.Helper()
		if err := db.Transaction(func(tx *gorm.DB) error { return ApplyJWKS(tx, clients, job, keys, time.Now().UTC()) }); err != nil {
			t.Fatal(err)
		}
	}
	active := func(key string, want bool) {
		t.Helper()
		got, err := ActiveKey(db, clients[0], key)
		if err != nil || got != want {
			t.Fatalf("key active %v, want %v: %v", got, want, err)
		}
	}
	active(first, false)
	apply(jobs[0], []string{first})
	active(first, true)
	// An older replica cannot overwrite the first committed snapshot.
	apply(jobs[0], []string{second})
	active(second, false)
	active(first, true)
	view, version, err := View(db, clients)
	if err != nil || view.JWKSStatus["source"].ActiveKeys != 1 || version != 2 {
		t.Fatalf("status/version: %+v %d %v", view, version, err)
	}
	ageJWKSSnapshot(t, db, true)
	active(first, false)
	jobs, _ = PlanJWKSSync(db, clients)
	apply(jobs[0], []string{first, second})
	active(first, true)
	active(second, true)
	ageJWKSSnapshot(t, db, false)
	jobs, _ = PlanJWKSSync(db, clients)
	apply(jobs[0], []string{second})
	active(first, false)
	active(second, true)
	ageJWKSSnapshot(t, db, false)
	jobs, _ = PlanJWKSSync(db, clients)
	apply(jobs[0], []string{first, second})
	active(first, false) // retired keys never return, even if republished
	active(second, true)
	clients[0].RedirectURIs = []string{"https://new.test/callback"}
	active(second, false)
}

func TestSenderJWKSChangesFencePendingFetch(t *testing.T) {
	for _, change := range []string{"remove", "secret", "callback", "version", "disable", "owner"} {
		t.Run(change, func(t *testing.T) {
			db, clients := jwksDB(t)
			jobs, _ := PlanJWKSSync(db, clients)
			key := base64.RawURLEncoding.EncodeToString([]byte(strings.Repeat("x", 32)))
			switch change {
			case "remove":
				if err := db.Transaction(func(tx *gorm.DB) error { return SaveSettings(tx, clients, 2, Config{}, nil) }); err != nil {
					t.Fatal(err)
				}
			case "secret":
				clients[0].CredentialGeneration = "new"
			case "callback":
				clients[0].RedirectURIs = []string{"https://new.test/callback"}
			case "version":
				db.Model(&store.ServiceDelegationSettings{}).Where("id = 1").Update("version", 3)
			case "disable":
				clients[0].Disabled = true
			case "owner":
				db.Create(&store.ServiceDelegationSenderKey{JKT: key, OwnerInstance: "other", CredentialGeneration: "other", Active: true})
			}
			if err := db.Transaction(func(tx *gorm.DB) error { return ApplyJWKS(tx, clients, jobs[0], []string{key}, time.Now().UTC()) }); err != nil {
				t.Fatal(err)
			}
			if ok, err := ActiveKey(db, clients[0], key); err != nil || ok {
				t.Fatalf("stale/conflicting key accepted: %v", err)
			}
		})
	}
}
