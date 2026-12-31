package documentmigration

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	"image/png"
	"io"
	"net/http"
	"strings"

	"app/internal/store"
	"github.com/google/uuid"
	_ "golang.org/x/image/webp"
	"gorm.io/gorm"
)

type Asset struct {
	File    *BinaryFile `json:"file,omitempty"`
	MIME    string      `json:"mime"`
	Data    []byte      `json:"data"`
	SHA     string      `json:"sha256"`
	Warning string      `json:"warning,omitempty"`
}

// RestorePackagedImageEncoding reproduces the old GIF/WebP-to-PNG export only
// when fresh source bytes reproduce the packaged asset exactly. All remaining
// source evidence is still checked against the original manifest by Node.
func RestorePackagedImageEncoding(source *Source, packaged Source) error {
	for id, current := range source.Assets {
		previous, ok := packaged.Assets[id]
		if !ok || previous.MIME != "image/png" || (current.MIME != "image/gif" && current.MIME != "image/webp") {
			continue
		}
		if len(current.Data) > 10<<20 {
			return fmt.Errorf("legacy source image size mismatch %s", id)
		}
		cfg, _, err := image.DecodeConfig(bytes.NewReader(current.Data))
		if err != nil || cfg.Width < 1 || cfg.Height < 1 || int64(cfg.Width)*int64(cfg.Height) > 40000000 {
			return fmt.Errorf("unsupported legacy image decoding %s", id)
		}
		decoded, _, err := image.Decode(bytes.NewReader(current.Data))
		if err != nil {
			return fmt.Errorf("cannot decode legacy source image %s", id)
		}
		var encoded bytes.Buffer
		if err := png.Encode(&encoded, decoded); err != nil {
			return err
		}
		warning := ""
		if current.MIME == "image/gif" {
			warning = "animated_image_first_frame_only"
		}
		data := encoded.Bytes()
		if !bytes.Equal(data, previous.Data) || sum(data) != previous.SHA || warning != previous.Warning {
			return fmt.Errorf("legacy source image changed %s", id)
		}
		source.Assets[id] = Asset{MIME: "image/png", Data: data, SHA: sum(data), Warning: warning}
	}
	return nil
}

type TemporaryReader interface {
	GetTemporary(context.Context, string) (io.ReadCloser, error)
}

// HydrateResources retrieves only file IDs from frozen source documents. It
// preserves the original bytes (including animated images) for API uploads and
// never fetches user-controlled network URLs.
func HydrateResources(ctx context.Context, tx *gorm.DB, reader TemporaryReader, source *Source, ids []string) error {
	source.Assets = map[string]Asset{}
	metadata, err := MarshalSource(*source)
	if err != nil {
		return err
	}
	encodedBudget := int64(len(metadata))
	if len(ids) > 10000 {
		return errors.New("too many document resources")
	}
	seen := map[string]bool{}
	for _, id := range ids {
		parsed, err := uuid.Parse(id)
		if err != nil || parsed.String() != id {
			return errors.New("invalid source resource ID")
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		var file store.TemporaryFile
		if err := tx.First(&file, "id = ?", id).Error; err != nil {
			return fmt.Errorf("missing source resource %s", id)
		}
		if file.SizeBytes < 0 || file.SizeBytes > 500<<20 {
			return fmt.Errorf("invalid source resource size %s", id)
		}
		// A Base64 payload is already too large even without entry metadata.
		encodedBudget += ((file.SizeBytes + 2) / 3) * 4
		if encodedBudget > MaxSourceJSONBytes {
			return ErrSourceJSONTooLarge
		}
		stream, err := reader.GetTemporary(ctx, file.ObjectKey)
		if err != nil {
			return fmt.Errorf("read source resource %s", id)
		}
		data, readErr := io.ReadAll(io.LimitReader(stream, (500<<20)+1))
		stream.Close()
		if readErr != nil || int64(len(data)) != file.SizeBytes {
			return fmt.Errorf("source resource size mismatch %s", id)
		}
		typ := strings.Split(http.DetectContentType(data), ";")[0]
		if len(data) >= 12 && bytes.Equal(data[4:8], []byte("ftyp")) && (bytes.Equal(data[8:12], []byte("avif")) || bytes.Equal(data[8:12], []byte("avis"))) {
			typ = "image/avif"
		}
		source.Assets[id] = Asset{MIME: typ, Data: data, SHA: sum(data)}
	}
	return nil
}
