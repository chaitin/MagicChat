package settings

import (
	"app/internal/config"
	"context"
	"testing"
)

func TestDocumentModuleConfigurationPersistsAndOverridesEnvironment(t *testing.T) {
	ctx := context.Background()
	db := openSettingsTestDB(t)
	deps := Dependencies{DB: db, DocumentDefaults: config.MagicDocConfig{Enabled: true, ExternalURL: "http://old.internal:8080", MaxDocumentBytes: 12345}}
	service := NewService(deps)
	initial, err := service.GetModules(ctx)
	if err != nil || initial.DocumentServiceURL != deps.DocumentDefaults.ExternalURL {
		t.Fatalf("fallback: %#v %v", initial, err)
	}
	updated, err := service.UpdateModules(ctx, ModuleSettings{DocumentServiceURL: " http://10.10.4.141:18084/ "})
	if err != nil || updated.DocumentServiceURL != "http://10.10.4.141:18084" {
		t.Fatalf("save: %#v %v", updated, err)
	}
	restarted := NewService(deps)
	current, err := restarted.DocumentConfig(ctx)
	if err != nil || current.ExternalURL != updated.DocumentServiceURL || !current.Enabled || current.MaxDocumentBytes != 12345 {
		t.Fatalf("persisted config: %#v %v", current, err)
	}
	info, err := restarted.GetPublicInfo(ctx)
	if err != nil || !info.DocumentsEnabled {
		t.Fatalf("enabled public info: %#v %v", info, err)
	}
	_, err = restarted.UpdateModules(ctx, ModuleSettings{})
	if err != nil {
		t.Fatal(err)
	}
	restarted = NewService(deps)
	current, err = restarted.DocumentConfig(ctx)
	if err != nil || current.Enabled || current.ExternalURL != "" {
		t.Fatalf("explicit disable must override env: %#v %v", current, err)
	}
	info, err = restarted.GetPublicInfo(ctx)
	if err != nil || info.DocumentsEnabled {
		t.Fatalf("disabled public info: %#v %v", info, err)
	}
	_, err = restarted.UpdateModules(ctx, ModuleSettings{DocumentServiceURL: "https://new.example"})
	if err != nil {
		t.Fatal(err)
	}
	current, err = restarted.DocumentConfig(ctx)
	if err != nil || current.ExternalURL != "https://new.example" || !current.Enabled {
		t.Fatalf("reenabled config: %#v %v", current, err)
	}
}

func TestDocumentModuleRejectsInvalidOriginsWithoutChangingConfiguration(t *testing.T) {
	ctx := context.Background()
	service := NewService(Dependencies{DB: openSettingsTestDB(t)})
	for _, value := range []string{"ftp://example.com", "https://user:pass@example.com", "https://example.com/path", "https://example.com?", "https://example.com#fragment", "https://*.example.com"} {
		if _, err := service.UpdateModules(ctx, ModuleSettings{DocumentServiceURL: value}); ErrorCodeOf(err) != CodeInvalidRequest {
			t.Errorf("accepted %q: %v", value, err)
		}
	}
	current, err := service.GetModules(ctx)
	if err != nil || current.DocumentServiceURL != "" {
		t.Fatalf("invalid updates changed config: %#v %v", current, err)
	}
}

func TestMeetingModulePersistsAndClearingOverridesEnvironment(t *testing.T) {
	ctx := context.Background()
	db := openSettingsTestDB(t)
	deps := Dependencies{DB: db, MeetingDefaults: config.MagicMeetConfig{Enabled: true, PublicURL: "https://default.meet"}}
	service := NewService(deps)
	initial, err := service.GetModules(ctx)
	if err != nil || initial.MeetingPublicURL != deps.MeetingDefaults.PublicURL {
		t.Fatalf("default: %+v %v", initial, err)
	}
	_, err = service.UpdateModules(ctx, ModuleSettings{DocumentServiceURL: "https://docs.test", MeetingPublicURL: " https://meet.test/ "})
	if err != nil {
		t.Fatal(err)
	}
	service = NewService(deps)
	current, err := service.MeetingConfig(ctx)
	if err != nil || !current.Enabled || current.PublicURL != "https://meet.test" {
		t.Fatalf("persisted: %+v %v", current, err)
	}
	_, err = service.UpdateModules(ctx, ModuleSettings{DocumentServiceURL: "https://docs.test"})
	if err != nil {
		t.Fatal(err)
	}
	service = NewService(deps)
	current, err = service.MeetingConfig(ctx)
	if err != nil || current.Enabled || current.PublicURL != "" {
		t.Fatalf("clearing must override env: %+v %v", current, err)
	}
	doc, err := service.DocumentConfig(ctx)
	if err != nil || !doc.Enabled || doc.ExternalURL != "https://docs.test" {
		t.Fatalf("other module changed: %+v %v", doc, err)
	}
	_, err = service.UpdateModules(ctx, ModuleSettings{DocumentServiceURL: "https://docs.test", MeetingPublicURL: "http://10.10.4.141:8090/"})
	if err != nil {
		t.Fatal(err)
	}
	current, err = NewService(deps).MeetingConfig(ctx)
	if err != nil || !current.Enabled || current.PublicURL != "http://10.10.4.141:8090" {
		t.Fatalf("reenabled: %+v %v", current, err)
	}
}

func TestMeetingModuleRejectsInvalidOriginsAtomically(t *testing.T) {
	ctx := context.Background()
	service := NewService(Dependencies{DB: openSettingsTestDB(t)})
	initial := ModuleSettings{DocumentServiceURL: "https://docs.test", MeetingPublicURL: "https://meet.test"}
	if _, err := service.UpdateModules(ctx, initial); err != nil {
		t.Fatal(err)
	}
	for _, address := range []string{"ftp://meet.test", "http://u:p@meet.test", "http://meet.test/path", "https://u:p@meet.test", "https://meet.test/path", "https://meet.test?", "https://meet.test#", "https://*.test"} {
		if _, err := service.UpdateModules(ctx, ModuleSettings{MeetingPublicURL: address}); ErrorCodeOf(err) != CodeInvalidRequest {
			t.Fatalf("accepted %q: %v", address, err)
		}
	}
	current, err := service.GetModules(ctx)
	if err != nil || current != initial {
		t.Fatalf("invalid update changed modules: %+v %v", current, err)
	}
}
