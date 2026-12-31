package config

import (
	"fmt"

	"app/internal/uimessage"
)

// UI messages are enabled by default. Enabling also enforces
// UI fallback protocol 1 on every authenticated HTTP and WebSocket connection.
type UIMessagesConfig struct {
	Enabled              bool
	RequestRate          int64
	RequestBurst         int64
	AppConcurrency       int64
	GlobalConcurrency    int64
	AppBytesPerSecond    int64
	AppBytesBurst        int64
	GlobalBytesPerSecond int64
	GlobalBytesBurst     int64
	DownloadConcurrency  int64
	DecodeConcurrency    int64
	DecodeMemoryBytes    int64
}

// UIMaxDecodeMemoryBytes includes headroom above the measured 16MP encoder RSS.
const UIMaxDecodeMemoryBytes int64 = 768 << 20

func DefaultUIMessagesConfig() UIMessagesConfig {
	return UIMessagesConfig{Enabled: true, RequestRate: 1, RequestBurst: 5, AppConcurrency: 2, GlobalConcurrency: 8, AppBytesPerSecond: 5 << 20, AppBytesBurst: 20 << 20, GlobalBytesPerSecond: 20 << 20, GlobalBytesBurst: 80 << 20, DownloadConcurrency: 4, DecodeConcurrency: 2, DecodeMemoryBytes: 1 << 30}
}
func loadUIMessagesConfig() (UIMessagesConfig, error) {
	c := DefaultUIMessagesConfig()
	var err error
	c.Enabled, err = boolFromEnv("UI_MESSAGES_ENABLED", true)
	if err != nil {
		return c, err
	}
	fields := []struct {
		name  string
		value *int64
	}{
		{"REQUEST_RATE", &c.RequestRate}, {"REQUEST_BURST", &c.RequestBurst}, {"APP_CONCURRENCY", &c.AppConcurrency}, {"GLOBAL_CONCURRENCY", &c.GlobalConcurrency},
		{"APP_BYTES_PER_SECOND", &c.AppBytesPerSecond}, {"APP_BYTES_BURST", &c.AppBytesBurst}, {"GLOBAL_BYTES_PER_SECOND", &c.GlobalBytesPerSecond}, {"GLOBAL_BYTES_BURST", &c.GlobalBytesBurst},
		{"DOWNLOAD_CONCURRENCY", &c.DownloadConcurrency}, {"DECODE_CONCURRENCY", &c.DecodeConcurrency}, {"DECODE_MEMORY_BYTES", &c.DecodeMemoryBytes},
	}
	for _, f := range fields {
		n, err := positiveInt32FromEnv("UI_INGEST_"+f.name, int32(*f.value))
		if err != nil {
			return c, err
		}
		*f.value = int64(n)
	}
	return c, c.Validate()
}
func (c UIMessagesConfig) Validate() error {
	if c.AppBytesBurst < uimessage.MaxResourceDownloadBytes {
		return fmt.Errorf("UI_INGEST_APP_BYTES_BURST must be at least %d bytes to admit supported UI messages", uimessage.MaxResourceDownloadBytes)
	}
	if c.RequestRate <= 0 || c.RequestBurst <= 0 || c.AppConcurrency <= 0 || c.GlobalConcurrency <= 0 || c.AppBytesPerSecond <= 0 || c.GlobalBytesPerSecond <= 0 || c.GlobalBytesBurst < c.AppBytesBurst || c.DownloadConcurrency <= 0 || c.DecodeConcurrency <= 0 || c.DecodeMemoryBytes < UIMaxDecodeMemoryBytes {
		return fmt.Errorf("invalid finite UI resource ingestion limits")
	}
	return nil
}
