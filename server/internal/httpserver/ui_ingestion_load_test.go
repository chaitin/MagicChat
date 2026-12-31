package httpserver

import (
	"app/internal/config"
	"app/internal/store"
	"app/internal/uimessage"
	"context"
	"github.com/google/uuid"
	"net/url"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestUIIngestionLoad(t *testing.T) {
	dsn := os.Getenv("POSTGRES_TEST_DSN")
	if dsn == "" {
		t.Skip("POSTGRES_TEST_DSN missing")
	}
	base, err := store.OpenPostgres(dsn)
	if err != nil {
		t.Fatal(err)
	}
	schema := "ui_load_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if err = base.Exec("CREATE SCHEMA " + schema).Error; err != nil {
		t.Fatal(err)
	}
	defer base.Exec("DROP SCHEMA " + schema + " CASCADE")
	parsed, _ := url.Parse(dsn)
	q := parsed.Query()
	q.Set("search_path", schema)
	parsed.RawQuery = q.Encode()
	one, err := store.OpenPostgres(parsed.String())
	if err != nil {
		t.Fatal(err)
	}
	two, err := store.OpenPostgres(parsed.String())
	if err != nil {
		t.Fatal(err)
	}
	if err = one.AutoMigrate(&store.UIIngestBucket{}, &store.UIIngestLease{}); err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{UIMessages: config.DefaultUIMessagesConfig()}
	servers := []*Server{{db: one, cfg: cfg}, {db: two, cfg: cfg}}
	body := uimessage.Body{Type: "ui", Blocks: []uimessage.Block{{Type: "image", URL: "https://example.com/image.png", Alt: "fixture"}}}
	for _, sameApp := range []bool{true, false} {
		one.Exec("DELETE FROM ui_ingest_leases")
		one.Exec("DELETE FROM ui_ingest_buckets")
		var accepted, rejected, unexpected atomic.Int64
		start := make(chan struct{})
		releaseAll := make(chan struct{})
		var wg, entered sync.WaitGroup
		app := uuid.NewString()
		begin := time.Now()
		for i := 0; i < 100; i++ {
			wg.Add(1)
			entered.Add(1)
			go func(i int) {
				defer wg.Done()
				<-start
				id := app
				if !sameApp {
					id = uuid.NewString()
				}
				release, err := servers[i%2].acquireUIIngestion(context.Background(), id, body)
				if err != nil {
					if f, ok := err.(appRequestFailure); ok && f.Code == "rate_limited" {
						rejected.Add(1)
					} else {
						unexpected.Add(1)
						t.Log(err)
					}
					entered.Done()
					return
				}
				accepted.Add(1)
				entered.Done()
				<-releaseAll
				release()
			}(i)
		}
		close(start)
		entered.Wait()
		var count int64
		one.Model(&store.UIIngestLease{}).Count(&count)
		if count != 1 || accepted.Load() != 1 || unexpected.Load() != 0 || accepted.Load()+rejected.Load() != 100 {
			t.Errorf("admission accepted=%d rejected=%d unexpected=%d occupancy=%d", accepted.Load(), rejected.Load(), unexpected.Load(), count)
		}
		close(releaseAll)
		wg.Wait()
		one.Model(&store.UIIngestLease{}).Count(&count)
		if count != 0 {
			t.Fatal("leases leaked")
		}
		t.Logf("100 concurrent attempts, two server handles, sameApp=%v accepted=%d limited=%d elapsed=%s finalLeases=%d", sameApp, accepted.Load(), rejected.Load(), time.Since(begin), count)
	}
}
