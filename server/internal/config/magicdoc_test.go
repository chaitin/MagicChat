package config

import (
	"strconv"
	"strings"
	"testing"
)

func TestExternalMagicDocConfigUsesIndependentServiceWithoutSigningSecrets(t *testing.T) {
	t.Setenv("MAGICDOC_ENABLED", "true")
	t.Setenv("MAGICDOC_URL", "http://10.10.4.141:18084/")
	cfg, err := loadMagicDocConfig()
	if err != nil || cfg.ExternalURL != "http://10.10.4.141:18084" {
		t.Fatal(cfg, err)
	}
	for _, value := range []string{"file:///tmp/docs", "http://user:pass@10.10.4.141:18084", "http://10.10.4.141:18084/studio", "http://10.10.4.141:18084?token=x"} {
		t.Setenv("MAGICDOC_URL", value)
		if _, err := loadMagicDocConfig(); err == nil {
			t.Fatal("invalid external origin accepted", value)
		}
	}
}

func TestExternalMagicDocConfigAcceptsSingleOrigin(t *testing.T) {
	t.Setenv("MAGICDOC_ENABLED", "true")
	for _, value := range []string{"javascript:alert(1)", "http://user:pass@docs.example", "https://docs.example/studio/"} {
		t.Setenv("MAGICDOC_URL", value)
		if _, err := loadMagicDocConfig(); err == nil || !strings.Contains(err.Error(), "MAGICDOC_URL") {
			t.Fatalf("invalid document origin %q accepted: %v", value, err)
		}
	}
	for _, value := range []string{"https://docs.example/", "http://gateway:8080/"} {
		t.Setenv("MAGICDOC_URL", value)
		cfg, err := loadMagicDocConfig()
		if err != nil || cfg.ExternalURL != strings.TrimSuffix(value, "/") {
			t.Fatal("single origin was not normalized", cfg, err)
		}
	}
}

func TestMagicDocConfigDocumentSizeLimit(t *testing.T) {
	t.Setenv("MAGICDOC_ENABLED", "true")
	t.Setenv("MAGICDOC_URL", "http://10.10.4.141:18084")
	for _, size := range []int64{0, 1, 1 << 20, 50 << 20, 100 << 20, 200 << 20} {
		value, want := strconv.FormatInt(size, 10), size
		if size == 0 {
			value, want = "", 50<<20
		}
		t.Run("valid_"+value, func(t *testing.T) {
			t.Setenv("MAGICDOC_MAX_DOCUMENT_BYTES", " "+value+" ")
			cfg, err := loadMagicDocConfig()
			if err != nil || cfg.MaxDocumentBytes != want {
				t.Fatalf("limit=%d want=%d err=%v", cfg.MaxDocumentBytes, want, err)
			}
		})
	}
	for _, value := range []string{"0", "-1", "209715201", "9223372036854775808", "1.5", "invalid"} {
		t.Run("invalid_"+value, func(t *testing.T) {
			t.Setenv("MAGICDOC_MAX_DOCUMENT_BYTES", value)
			if _, err := loadMagicDocConfig(); err == nil || !strings.Contains(err.Error(), "MAGICDOC_MAX_DOCUMENT_BYTES") {
				t.Fatalf("invalid limit accepted: %v", err)
			}
		})
	}
}
func TestMagicDocConfigRequiresProviderWhenEnabled(t *testing.T) {
	t.Setenv("MAGICDOC_URL", "")
	t.Setenv("MAGICDOC_ENABLED", "false")
	if cfg, err := loadMagicDocConfig(); err != nil || cfg.Enabled {
		t.Fatal(cfg, err)
	}
	t.Setenv("MAGICDOC_ENABLED", "true")
	if _, err := loadMagicDocConfig(); err == nil || !strings.Contains(err.Error(), "MAGICDOC_URL") {
		t.Fatal("missing provider accepted", err)
	}
	t.Setenv("MAGICDOC_ENABLED", "invalid")
	if _, err := loadMagicDocConfig(); err == nil {
		t.Fatal("invalid flag accepted")
	}
}

func TestMagicDocCrossSiteTestFlagRejectsInvalidValues(t *testing.T) {
	t.Setenv("MAGICDOC_ENABLED", "false")
	t.Setenv("MAGICDOC_URL", "")
	for _, flag := range []string{"", "false", "true", "TRUE", "1", "enabled"} {
		t.Setenv("MAGICDOC_TEST_CROSS_SITE_LOGIN", flag)
		_, err := loadMagicDocConfig()
		valid := flag == "" || flag == "false" || flag == "true"
		if (err == nil) != valid {
			t.Fatalf("unexpected config validation for flag %q: %v", flag, err)
		}
	}
}
