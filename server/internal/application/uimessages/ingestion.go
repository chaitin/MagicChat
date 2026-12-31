package uimessages

import (
	"context"
	"errors"
	"fmt"
	"math"
	"time"

	"app/internal/config"
	"app/internal/store"
	"app/internal/uimessage"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func (s *Service) limits() config.UIMessagesConfig {
	c := s.config
	if c.RequestRate == 0 {
		defaults := config.DefaultUIMessagesConfig()
		defaults.Enabled = c.Enabled
		c = defaults
	}
	return c
}

// Admission is shared by all connections and instances. Reserve the bounded
// worst-case download and decode capacity before DNS or media parsing. Failed
// executions retain consumed tokens; leases only represent current occupancy.
func (s *Service) AcquireIngestion(ctx context.Context, appID string, body uimessage.Body) (func(), error) {
	var download, memory int64
	_ = body.Walk(func(b *uimessage.Block) error {
		if b.Type == "image" {
			download += uimessage.MaxImageDownloadBytes
			// Includes pixel buffers and the native WebP encoder; calibrated by RSS workload.
			memory = max(memory, config.UIMaxDecodeMemoryBytes)
		}
		if b.Icon != "" {
			download += uimessage.MaxIconDownloadBytes
			memory = max(memory, 4<<20)
		}
		return nil
	})
	if download == 0 {
		return func() {}, nil
	}
	c := s.limits()
	if err := c.Validate(); err != nil {
		return nil, err
	}
	lease := store.UIIngestLease{ID: uuid.NewString(), AppID: appID, MemoryBytes: memory}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		now := time.Now().UTC()
		if tx.Dialector.Name() == "postgres" {
			if err := tx.Raw("SELECT clock_timestamp()").Scan(&now).Error; err != nil {
				return err
			}
		}
		global := store.UIIngestBucket{Key: "global", Bytes: float64(c.GlobalBytesBurst), UpdatedAt: now}
		app := store.UIIngestBucket{Key: "app/" + appID, Tokens: float64(c.RequestBurst), Bytes: float64(c.AppBytesBurst), UpdatedAt: now}
		for _, b := range []*store.UIIngestBucket{&global, &app} {
			if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(b).Error; err != nil {
				return err
			}
			if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(b, "key = ?", b.Key).Error; err != nil {
				return err
			}
		}
		if err := tx.Where("expires_at <= ?", now).Delete(&store.UIIngestLease{}).Error; err != nil {
			return err
		}
		var occupancy struct {
			Count  int64
			Memory int64
		}
		if err := tx.Model(&store.UIIngestLease{}).Select("COUNT(*) AS count, COALESCE(SUM(memory_bytes),0) AS memory").Scan(&occupancy).Error; err != nil {
			return err
		}
		var appCount int64
		if err := tx.Model(&store.UIIngestLease{}).Where("app_id = ?", appID).Count(&appCount).Error; err != nil {
			return err
		}
		if appCount >= c.AppConcurrency || occupancy.Count >= min(c.GlobalConcurrency, c.DownloadConcurrency, c.DecodeConcurrency) || occupancy.Memory+memory > c.DecodeMemoryBytes {
			return limited(1)
		}
		replenish := func(b *store.UIIngestBucket, rate, burst, byteRate, byteBurst int64) {
			seconds := max(0, now.Sub(b.UpdatedAt).Seconds())
			b.Tokens = math.Min(float64(burst), b.Tokens+seconds*float64(rate))
			b.Bytes = math.Min(float64(byteBurst), b.Bytes+seconds*float64(byteRate))
		}
		replenish(&app, c.RequestRate, c.RequestBurst, c.AppBytesPerSecond, c.AppBytesBurst)
		replenish(&global, 0, 0, c.GlobalBytesPerSecond, c.GlobalBytesBurst)
		wait := max((1-app.Tokens)/float64(c.RequestRate), (float64(download)-app.Bytes)/float64(c.AppBytesPerSecond), (float64(download)-global.Bytes)/float64(c.GlobalBytesPerSecond))
		if app.Tokens < 1 || app.Bytes < float64(download) || global.Bytes < float64(download) {
			return limited(min(60, max(1, int(math.Ceil(wait)))))
		}
		app.Tokens--
		app.Bytes -= float64(download)
		global.Bytes -= float64(download)
		for _, b := range []*store.UIIngestBucket{&global, &app} {
			b.UpdatedAt = now
			if err := tx.Save(b).Error; err != nil {
				return err
			}
		}
		lease.ExpiresAt = now.Add(time.Minute)
		return tx.Create(&lease).Error
	})
	if err != nil {
		return nil, err
	}
	stop := make(chan struct{})
	go func() {
		ticker := time.NewTicker(5 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-stop:
				return
			case <-ticker.C:
				heartbeat, cancel := context.WithTimeout(context.Background(), 3*time.Second)
				_ = s.db.WithContext(heartbeat).Model(&store.UIIngestLease{}).Where("id = ?", lease.ID).Update("expires_at", time.Now().UTC().Add(time.Minute)).Error
				cancel()
			}
		}
	}()
	return func() {
		close(stop)
		cleanup, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = s.db.WithContext(cleanup).Where("id = ?", lease.ID).Delete(&store.UIIngestLease{}).Error
	}, nil
}
func limited(seconds int) error {
	return Error{Code: "rate_limited", Message: "应用资源接入繁忙，请使用原请求 ID 稍后重试", RetryAfterSeconds: seconds}
}
func fieldFailure(path string, err error) error {
	var failure Error
	if !errors.As(err, &failure) {
		failure = newError("internal_error", "资源处理失败")
	}
	failure.Message = fmt.Sprintf("%s: %s", path, failure.Message)
	return failure
}
