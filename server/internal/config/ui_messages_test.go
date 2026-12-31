package config

import (
	"strconv"
	"testing"
)

func TestUIIngestionBurstCapacity(t *testing.T) {
	// A supported message can contain three 5 MiB images and five 256 KiB icons.
	const minimum int64 = 3*(5<<20) + 5*(256<<10)
	for _, bytes := range []int64{5 << 20, 15 << 20, minimum - 1, minimum, 20 << 20} {
		t.Run(strconv.FormatInt(bytes, 10), func(t *testing.T) {
			cfg := DefaultUIMessagesConfig()
			cfg.AppBytesBurst = bytes
			err := cfg.Validate()
			if (err != nil) != (bytes < minimum) {
				t.Fatalf("AppBytesBurst=%d: %v", bytes, err)
			}
		})
	}
	cfg := DefaultUIMessagesConfig()
	cfg.AppBytesBurst, cfg.GlobalBytesBurst = minimum, minimum
	if err := cfg.Validate(); err != nil {
		t.Fatalf("minimum bursts must admit the maximum message: %v", err)
	}
	cfg.GlobalBytesBurst--
	if err := cfg.Validate(); err == nil {
		t.Fatal("global burst smaller than a supported reservation was accepted")
	}
}

func TestLoadUIIngestionRejectsInsufficientBurst(t *testing.T) {
	t.Setenv("UI_INGEST_APP_BYTES_BURST", "5242880")
	if _, err := loadUIMessagesConfig(); err == nil {
		t.Fatal("accepted a burst that would permanently throttle supported messages")
	}
	t.Setenv("UI_INGEST_APP_BYTES_BURST", "17039360")
	t.Setenv("UI_INGEST_GLOBAL_BYTES_BURST", "17039360")
	if _, err := loadUIMessagesConfig(); err != nil {
		t.Fatal(err)
	}
}
