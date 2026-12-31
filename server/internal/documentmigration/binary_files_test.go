package documentmigration

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

type zeroStream struct{}

func (zeroStream) Read(b []byte) (int, error) { clear(b); return len(b), nil }

type largeTemporaryReader struct{ size int64 }

func (r largeTemporaryReader) GetTemporary(context.Context, string) (io.ReadCloser, error) {
	return io.NopCloser(io.LimitReader(zeroStream{}, r.size)), nil
}

func TestLargeFileSourceAcrossGoAndNode(t *testing.T) {
	db := database(t)
	db.Exec("CREATE TABLE temporary_files(id text,object_key text,size_bytes integer,created_at datetime,expires_at datetime)")
	id := "10000000-0000-4000-8000-000000000099"
	const size = 400 << 20
	db.Exec("INSERT INTO temporary_files(id,object_key,size_bytes)VALUES(?,?,?)", id, "temporary/file", size)
	db.Exec("UPDATE documents SET initial_markdown=?", "[report.bin](attachment:"+id+")")
	root := t.TempDir()
	source, err := SnapshotFiles(context.Background(), db, nil, instanceID, projectID, root)
	if err != nil {
		t.Fatal(err)
	}
	if err := HydrateResourceFiles(context.Background(), db, largeTemporaryReader{size}, &source, []string{id, id}, root); err != nil {
		t.Fatal(err)
	}
	raw, err := MarshalSource(source)
	if err != nil {
		t.Fatal(err)
	}
	if len(raw) > 10000 || bytes.Contains(raw, []byte("\"data\"")) {
		t.Fatal("binary data leaked into source JSON")
	}
	asset := source.Assets[id]
	if asset.File == nil || asset.File.Size != size || len(asset.Data) != 0 {
		t.Fatal("file reference missing")
	}
	info, err := os.Stat(filepath.Join(root, asset.File.Path))
	if err != nil || info.Size() != size || info.Mode().Perm() != 0600 {
		t.Fatal("private file not retained", err)
	}
	tool, err := filepath.Abs("../../../tools/document-migration")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(tool, "node_modules/tsx")); err != nil {
		t.Skip("Node dependencies unavailable")
	}
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("Node unavailable")
	}
	sourcePath := filepath.Join(root, "source.json")
	if err := os.WriteFile(sourcePath, raw, 0600); err != nil {
		t.Fatal(err)
	}
	output := filepath.Join(t.TempDir(), "package")
	cmd := exec.Command("node", "--import", "tsx", "src/migrate-cli.ts", "export", "--source", sourcePath, "--package", output)
	cmd.Dir = tool
	result, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("Node export failed: %v %s", err, result)
	}
	if !strings.Contains(string(result), "exported") {
		t.Fatal(string(result))
	}
	fresh, err := SnapshotFiles(context.Background(), db, nil, instanceID, projectID, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	next := t.TempDir()
	if err := HydrateResourceFiles(context.Background(), db, largeTemporaryReader{size}, &fresh, []string{id}, next); err != nil {
		t.Fatal(err)
	}
	current, err := MarshalSource(fresh)
	if err != nil || !bytes.Equal(raw, current) {
		t.Fatal("source digest unstable", err)
	}
	t.Logf("400 MiB resource, %d byte source JSON", len(raw))
}

func TestExternalFileManifestCopiesAndChecksOriginalBytes(t *testing.T) {
	root := t.TempDir()
	out := t.TempDir()
	data := []byte("original external attachment")
	if err := os.WriteFile(filepath.Join(root, "report.bin"), data, 0600); err != nil {
		t.Fatal(err)
	}
	ref := &BinaryFile{Path: "report.bin", Size: int64(len(data)), SHA: sum(data)}
	assets := map[string]Asset{"reports/report.bin": {MIME: "application/octet-stream", SHA: sum(data), File: ref}}
	encoded, _ := json.Marshal(assets)
	result, err := ReadExternalAssetFiles(bytes.NewReader(encoded), root, out)
	if err != nil {
		t.Fatal(err)
	}
	stored := result["reports/report.bin"]
	actual, err := os.ReadFile(filepath.Join(out, stored.File.Path))
	if err != nil || !bytes.Equal(actual, data) || len(stored.Data) != 0 {
		t.Fatal("file source changed", err)
	}
	bad := *ref
	bad.SHA = "wrong"
	assets["reports/report.bin"] = Asset{MIME: "application/octet-stream", SHA: "wrong", File: &bad}
	encoded, _ = json.Marshal(assets)
	if _, err := ReadExternalAssetFiles(bytes.NewReader(encoded), root, t.TempDir()); err == nil {
		t.Fatal("corrupt source accepted")
	}
	outside := filepath.Join(t.TempDir(), "outside")
	os.WriteFile(outside, data, 0600)
	os.Symlink(outside, filepath.Join(root, "link"))
	for _, key := range []string{"../outside", "link"} {
		if _, err := resolveAssetFile(root, key); err == nil {
			t.Fatal("escaping file accepted")
		}
	}
}

func TestSnapshotFilesStoresOfficeOriginalSeparately(t *testing.T) {
	db := database(t)
	for _, q := range []string{"ALTER TABLE documents ADD COLUMN original_object_key text", "ALTER TABLE documents ADD COLUMN original_file_type text", "UPDATE documents SET document_type='document', original_object_key='private/original', original_file_type='docx'"} {
		if err := db.Exec(q).Error; err != nil {
			t.Fatal(err)
		}
	}
	root := t.TempDir()
	reader := &privateSourceReader{data: []byte("office original bytes")}
	s, err := SnapshotFiles(context.Background(), db, reader, instanceID, projectID, root)
	if err != nil {
		t.Fatal(err)
	}
	d := s.Documents[0]
	if d.Binary == nil || len(d.File) != 0 || d.Binary.SHA != sum(reader.data) || d.Format != "docx" {
		t.Fatal("office file not externalized")
	}
	b, err := os.ReadFile(filepath.Join(root, d.Binary.Path))
	if err != nil || !bytes.Equal(b, reader.data) {
		t.Fatal("office bytes changed", err)
	}
}

type resourceMapReader map[string][]byte

func (r resourceMapReader) GetTemporary(_ context.Context, key string) (io.ReadCloser, error) {
	data, ok := r[key]
	if !ok {
		return nil, os.ErrNotExist
	}
	return io.NopCloser(bytes.NewReader(data)), nil
}

func TestFileBackedMarkdownResourceDiscoveryAcrossGoAndNode(t *testing.T) {
	db := database(t)
	for _, q := range []string{"ALTER TABLE documents ADD COLUMN original_object_key text", "ALTER TABLE documents ADD COLUMN original_file_type text", "UPDATE documents SET document_type='markdown', original_object_key='private/source.md', original_file_type='md'", "CREATE TABLE temporary_files(id text,object_key text,size_bytes integer,created_at datetime,expires_at datetime)"} {
		if err := db.Exec(q).Error; err != nil {
			t.Fatal(err)
		}
	}
	imageID := "10000000-0000-4000-8000-000000000098"
	attachmentID := "10000000-0000-4000-8000-000000000099"
	markdown := []byte("![image](attachment:" + imageID + ")\n\n[report.bin](attachment:" + attachmentID + ")")
	root := t.TempDir()
	source, err := SnapshotFiles(context.Background(), db, &privateSourceReader{data: markdown}, instanceID, projectID, root)
	if err != nil {
		t.Fatal(err)
	}
	if source.Documents[0].Binary == nil || source.Documents[0].Format != "md" || source.Documents[0].Markdown != nil {
		t.Fatal("Markdown must be represented exclusively by a binary file")
	}
	tool, err := filepath.Abs("../../../tools/document-migration")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(tool, "node_modules/tsx")); err != nil {
		t.Skip("Node dependencies unavailable")
	}
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("Node unavailable")
	}
	sourcePath := filepath.Join(root, "source.json")
	writeSource := func() {
		raw, err := MarshalSource(source)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(sourcePath, raw, 0600); err != nil {
			t.Fatal(err)
		}
	}
	writeSource()
	output := filepath.Join(t.TempDir(), "package")
	invoke := func(command string) []byte {
		cmd := exec.Command("node", "--import", "tsx", "src/migrate-cli.ts", command, "--source", sourcePath, "--package", output)
		cmd.Dir = tool
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		result, err := cmd.Output()
		if err != nil {
			t.Fatalf("%s failed: %v %s %s", command, err, result, stderr.String())
		}
		return result
	}
	var ids []string
	if err := json.Unmarshal(invoke("resource-ids"), &ids); err != nil {
		t.Fatal(err)
	}
	if len(ids) != 2 || ids[0] != imageID || ids[1] != attachmentID {
		t.Fatalf("file Markdown resources missing: %v", ids)
	}
	image := []byte("GIF89a image bytes")
	attachment := []byte("attachment bytes")
	for _, file := range []struct {
		id, key string
		data    []byte
	}{{imageID, "temporary/image", image}, {attachmentID, "temporary/attachment", attachment}} {
		if err := db.Exec("INSERT INTO temporary_files(id,object_key,size_bytes)VALUES(?,?,?)", file.id, file.key, len(file.data)).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := HydrateResourceFiles(context.Background(), db, resourceMapReader{"temporary/image": image, "temporary/attachment": attachment}, &source, ids, root); err != nil {
		t.Fatal(err)
	}
	writeSource()
	result := invoke("export")
	if !strings.Contains(string(result), `"problems": []`) {
		t.Fatalf("hydrated package should pass preflight: %s", result)
	}
}
