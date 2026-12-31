package documentmigration

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"app/internal/store"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

type BinaryFile struct {
	Path string `json:"path"`
	Size int64  `json:"size"`
	SHA  string `json:"sha256"`
}

func (a Asset) MarshalJSON() ([]byte, error) {
	if a.File != nil {
		return json.Marshal(struct {
			MIME    string      `json:"mime"`
			File    *BinaryFile `json:"file"`
			SHA     string      `json:"sha256"`
			Warning string      `json:"warning,omitempty"`
		}{a.MIME, a.File, a.SHA, a.Warning})
	}
	type inline struct {
		MIME    string `json:"mime"`
		Data    []byte `json:"data"`
		SHA     string `json:"sha256"`
		Warning string `json:"warning,omitempty"`
	}
	return json.Marshal(inline{a.MIME, a.Data, a.SHA, a.Warning})
}

// StoreBinary writes a private, content-addressed file with constant working
// memory. Only the small JSON reference is passed between Go and Node.
func StoreBinary(root string, reader io.Reader, limit int64) (ref BinaryFile, mime string, err error) {
	dir := filepath.Join(root, "blobs")
	if err = os.MkdirAll(dir, 0700); err != nil {
		return
	}
	f, err := os.CreateTemp(dir, ".blob-")
	if err != nil {
		return ref, "", err
	}
	defer func() { f.Close(); os.Remove(f.Name()) }()
	buffered := bufio.NewReader(reader)
	prefix, _ := buffered.Peek(512)
	mime = strings.Split(http.DetectContentType(prefix), ";")[0]
	if len(prefix) >= 12 && string(prefix[4:8]) == "ftyp" && (string(prefix[8:12]) == "avif" || string(prefix[8:12]) == "avis") {
		mime = "image/avif"
	}
	hash := sha256.New()
	size, err := io.Copy(io.MultiWriter(f, hash), io.LimitReader(buffered, limit+1))
	if err != nil {
		return ref, "", err
	}
	if size > limit {
		return ref, "", errors.New("source binary exceeds file size limit")
	}
	if err = f.Sync(); err != nil {
		return ref, "", err
	}
	if err = f.Close(); err != nil {
		return ref, "", err
	}
	sha := hex.EncodeToString(hash.Sum(nil))
	ref = BinaryFile{Path: "blobs/" + sha, Size: size, SHA: sha}
	target := filepath.Join(root, filepath.FromSlash(ref.Path))
	if err = os.Rename(f.Name(), target); err != nil {
		return ref, "", err
	}
	directory, err := os.Open(dir)
	if err != nil {
		return ref, "", err
	}
	err = directory.Sync()
	directory.Close()
	if err != nil {
		return ref, "", err
	}
	return ref, mime, nil
}

func readBlobFile(ctx context.Context, reader BlobReader, key, root string) (*BinaryFile, error) {
	if reader == nil {
		return nil, errors.New("object storage required")
	}
	stream, err := reader.GetPrivate(ctx, key)
	if err != nil {
		return nil, err
	}
	defer stream.Close()
	ref, _, err := StoreBinary(root, stream, 256<<20)
	return &ref, err
}

func HydrateResourceFiles(ctx context.Context, tx *gorm.DB, reader TemporaryReader, source *Source, ids []string, root string) error {
	source.Assets = map[string]Asset{}
	if len(ids) > 10000 {
		return errors.New("too many document resources")
	}
	for _, id := range ids {
		parsed, err := uuid.Parse(id)
		if err != nil || parsed.String() != id {
			return errors.New("invalid source resource ID")
		}
		if _, ok := source.Assets[id]; ok {
			continue
		}
		var file store.TemporaryFile
		if err := tx.First(&file, "id = ?", id).Error; err != nil {
			return fmt.Errorf("missing source resource %s", id)
		}
		if file.SizeBytes < 0 || file.SizeBytes > 500<<20 {
			return fmt.Errorf("invalid source resource size %s", id)
		}
		stream, err := reader.GetTemporary(ctx, file.ObjectKey)
		if err != nil {
			return fmt.Errorf("read source resource %s", id)
		}
		ref, mime, err := StoreBinary(root, stream, 500<<20)
		stream.Close()
		if err != nil {
			return err
		}
		if ref.Size != file.SizeBytes {
			return fmt.Errorf("source resource size mismatch %s", id)
		}
		source.Assets[id] = Asset{MIME: mime, SHA: ref.SHA, File: &ref}
	}
	return nil
}
