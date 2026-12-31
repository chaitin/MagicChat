package documentmigration

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/gif"
	"image/png"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

type imageReader struct{ data []byte }

func (r imageReader) GetTemporary(context.Context, string) (io.ReadCloser, error) {
	return io.NopCloser(bytes.NewReader(r.data)), nil
}
func TestHydrateOnlyReferencedImageAndValidateBytes(t *testing.T) {
	db := database(t)
	if err := db.Exec(`CREATE TABLE temporary_files(id text,object_key text,size_bytes integer,created_at datetime,expires_at datetime)`).Error; err != nil {
		t.Fatal(err)
	}
	data, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf1sAAAAASUVORK5CYII=")
	id := "10000000-0000-4000-8000-000000000099"
	db.Exec(`INSERT INTO temporary_files(id,object_key,size_bytes)VALUES(?,?,?)`, id, "temporary/image", len(data))
	source := Source{}
	if err := HydrateResources(context.Background(), db, imageReader{data}, &source, []string{id}); err != nil {
		t.Fatal(err)
	}
	if len(source.Assets) != 1 || source.Assets[id].MIME != "image/png" || source.Assets[id].SHA != sum(data) {
		t.Fatal("image not retained")
	}
	if err := HydrateResources(context.Background(), db, imageReader{[]byte("bad")}, &source, []string{id}); err == nil {
		t.Fatal("truncated image accepted")
	}
	if err := HydrateResources(context.Background(), db, imageReader{data}, &source, []string{"not-uuid"}); err == nil {
		t.Fatal("invalid image reference accepted")
	}
}

func TestHydrateResourcesPreservesFilesAndAnimatedImages(t *testing.T) {
	db := database(t)
	if err := db.Exec(`CREATE TABLE temporary_files(id text,object_key text,size_bytes integer,created_at datetime,expires_at datetime)`).Error; err != nil {
		t.Fatal(err)
	}
	id := "10000000-0000-4000-8000-000000000099"
	for _, data := range [][]byte{[]byte("GIF89a original animation bytes"), []byte("attachment body"), {}} {
		db.Exec(`DELETE FROM temporary_files`)
		db.Exec(`INSERT INTO temporary_files(id,object_key,size_bytes)VALUES(?,?,?)`, id, "temporary/file", len(data))
		source := Source{}
		if err := HydrateResources(context.Background(), db, imageReader{data}, &source, []string{id, id}); err != nil {
			t.Fatal(err)
		}
		if len(source.Assets) != 1 || !bytes.Equal(source.Assets[id].Data, data) || source.Assets[id].SHA != sum(data) {
			t.Fatal("source resource bytes changed")
		}
	}
}

func TestRestorePackagedImageEncoding(t *testing.T) {
	var animation bytes.Buffer
	frame := image.NewPaletted(image.Rect(0, 0, 2, 2), color.Palette{color.Black, color.White})
	frame.SetColorIndex(0, 0, 1)
	if err := gif.EncodeAll(&animation, &gif.GIF{Image: []*image.Paletted{frame, frame}, Delay: []int{10, 20}}); err != nil {
		t.Fatal(err)
	}
	webp, err := base64.StdEncoding.DecodeString("UklGRrIBAABXRUJQVlA4TKUBAAAvSsAYAA8w//M///MfeJAkbXvaSG7m8Q3GfYSBJekwQztm/IcZlgwnmWImn2BK7aFmBtnVir6q//8VOkFE/xm4baTIu8c48ArEo6+B3zFKYln3pqClSCKX0begFTAXFOLXHSyF8cCNcZEG4OywuA4KVVfJCiArU7GAgJI8+lJP/OKMT/fBAjevg1cYB7YVkFuWga2lyPi5I0HFy5YTpWIHg0RZpkniRVW9odHAKOwosWuOGdxIyn2OvaCDvhg/we6TwadPBPbqBV58MsLmMJ8yZnOWk8SRz4N+QoyPL+MnamzMvcE1rHNEr91F9GKZPVUcS9w7PhhH36suB9qPeYb/oLk6cuTiJ0wOK3m5h1cKjW6EVZCYMK7dxcKCBdgP9HkKr9gkAO2P8GKZGWVdIAatQa+1IDpt6qyorVwdy01xdW8Jkfk6xjEXmVQQ+HQdFr6OKhIN34dXWq0+0qr6EJSCeeVLH9+gvGTLyqM65PQ44ihzlTXxQKjKbAvshXgir7Lil9w4L2bvMycmjQcqXaMCO6BlY28i+FOLzbfI1vEqxAhotocAAA==")
	if err != nil {
		t.Fatal(err)
	}
	for name, data := range map[string][]byte{"gif": animation.Bytes(), "webp": webp} {
		t.Run(name, func(t *testing.T) {
			db := database(t)
			db.Exec(`CREATE TABLE temporary_files(id text,object_key text,size_bytes integer,created_at datetime,expires_at datetime)`)
			id := "10000000-0000-4000-8000-000000000099"
			db.Exec(`INSERT INTO temporary_files(id,object_key,size_bytes)VALUES(?,?,?)`, id, "temporary/image", len(data))
			fresh := func() Source {
				s, err := Snapshot(context.Background(), db, nil, instanceID, projectID)
				if err != nil {
					t.Fatal(err)
				}
				if err := HydrateResources(context.Background(), db, imageReader{data}, &s, []string{id}); err != nil {
					t.Fatal(err)
				}
				return s
			}
			// Independently reproduce the previous exporter's PNG and warning fields.
			decoded, _, err := image.Decode(bytes.NewReader(data))
			if err != nil {
				t.Fatal(err)
			}
			var encoded bytes.Buffer
			if err := png.Encode(&encoded, decoded); err != nil {
				t.Fatal(err)
			}
			warning := ""
			if name == "gif" {
				warning = "animated_image_first_frame_only"
			}
			packaged := fresh()
			packaged.Assets[id] = Asset{MIME: "image/png", Data: encoded.Bytes(), SHA: sum(encoded.Bytes()), Warning: warning}
			original, _ := json.Marshal(packaged)
			current := fresh()
			if err := RestorePackagedImageEncoding(&current, packaged); err != nil {
				t.Fatal(err)
			}
			restored, _ := json.Marshal(current)
			if !bytes.Equal(restored, original) {
				t.Fatal("legacy source digest changed")
			}
			modern := fresh()
			before, _ := json.Marshal(modern)
			if err := RestorePackagedImageEncoding(&modern, fresh()); err != nil {
				t.Fatal(err)
			}
			after, _ := json.Marshal(modern)
			if !bytes.Equal(before, after) {
				t.Fatal("modern package lost original bytes")
			}
			bad := packaged.Assets[id]
			bad.SHA = "changed"
			packaged.Assets[id] = bad
			changed := fresh()
			if err := RestorePackagedImageEncoding(&changed, packaged); err == nil {
				t.Fatal("changed legacy image accepted")
			}
			bad.SHA = sum(bad.Data)
			packaged.Assets[id] = bad
			changed = fresh()
			changed.Documents[0].Title = "changed"
			if err := RestorePackagedImageEncoding(&changed, packaged); err != nil {
				t.Fatal(err)
			}
			changedJSON, _ := json.Marshal(changed)
			if bytes.Equal(changedJSON, original) {
				t.Fatal("source evidence overwritten")
			}
			testLegacyNodeSourceCheck(t, original, restored, changedJSON)
		})
	}
}

func testLegacyNodeSourceCheck(t *testing.T, packaged, current, changed []byte) {
	t.Helper()
	tool, err := filepath.Abs("../../../tools/document-migration")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(tool, "node_modules/tsx")); err != nil {
		t.Skip("Node migration dependencies are not installed")
	}
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("Node is not installed")
	}
	root := filepath.Join(t.TempDir(), "package")
	source := filepath.Join(t.TempDir(), "source.json")
	if err := os.WriteFile(source, packaged, 0600); err != nil {
		t.Fatal(err)
	}
	run := func(command string) error {
		cmd := exec.Command("node", "--import", "tsx", "src/migrate-cli.ts", command, "--package", root, "--source", source, "--admin-url", "http://127.0.0.1:1")
		// Export does not accept admin URL semantically but ignores it.
		cmd.Dir = tool
		output, err := cmd.CombinedOutput()
		if err != nil {
			return fmt.Errorf("%w: %s", err, output)
		}
		return nil
	}
	if err := run("export"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(source, current, 0600); err != nil {
		t.Fatal(err)
	}
	if err := run("import-check"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(source, changed, 0600); err != nil {
		t.Fatal(err)
	}
	if err := run("import-check"); err == nil || !strings.Contains(err.Error(), "Source changed since export") {
		t.Fatalf("changed source must fail: %v", err)
	}
}
