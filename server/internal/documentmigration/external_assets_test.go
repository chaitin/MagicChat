package documentmigration

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

func TestReadExternalAssetsRequiresExactOfflineBytes(t *testing.T) {
	data := []byte("original attachment")
	manifest := map[string]Asset{"https://old.invalid/file.bin": {MIME: "application/octet-stream", Data: data, SHA: sum(data)}}
	raw, _ := json.Marshal(manifest)
	assets, err := ReadExternalAssets(bytes.NewReader(raw))
	if err != nil || !bytes.Equal(assets["https://old.invalid/file.bin"].Data, data) {
		t.Fatal("offline bytes not retained", err)
	}
	for _, raw := range []string{`{"https://old.invalid/image.png":{"mime":"image/png","data":"YmFk","sha256":"wrong"}}`, `{"file:///etc/passwd":{}}`, `{} {}`, `{"http://user:secret@example.com/file":{}}`} {
		if _, err := ReadExternalAssets(strings.NewReader(raw)); err == nil {
			t.Fatal("invalid manifest accepted")
		}
	}
}

func TestReadExternalAssetsRelativeLookupKeys(t *testing.T) {
	data := []byte("offline bytes")
	asset := Asset{MIME: "application/octet-stream", Data: data, SHA: sum(data)}
	for _, key := range []string{"images/x.png", "./images/x.png", "../files/report.bin", "/files/report.bin", "downloads/item?token=example", "images/my%20image.png", "图片/原图.png"} {
		t.Run(key, func(t *testing.T) {
			raw, _ := json.Marshal(map[string]Asset{key: asset})
			assets, err := ReadExternalAssets(bytes.NewReader(raw))
			if err != nil || !bytes.Equal(assets[key].Data, data) || assets[key].SHA != asset.SHA {
				t.Fatal("relative key or original bytes changed", err)
			}
		})
	}
	for _, key := range []string{"", "//files.example/x", "file:///tmp/x", "javascript:alert(1)", "data:text/plain,hello", "?token=example", "#fragment", "https:///x", "images/\\x", "images/%5cx", "images/%00x", "images/\nx", "%invalid"} {
		raw, _ := json.Marshal(map[string]Asset{key: asset})
		if _, err := ReadExternalAssets(bytes.NewReader(raw)); err == nil {
			t.Fatalf("invalid key accepted: %q", key)
		}
	}
}
