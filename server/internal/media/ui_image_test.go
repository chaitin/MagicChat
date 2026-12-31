package media

import (
	"bytes"
	"encoding/binary"
	"errors"
	"hash/crc32"
	"image"
	"image/png"
	"testing"
)

func TestUIBitmapChecksPixelsBeforeDecodeAndPadsIcon(t *testing.T) {
	var b bytes.Buffer
	if err := png.Encode(&b, image.NewRGBA(image.Rect(0, 0, 24, 12))); err != nil {
		t.Fatal(err)
	}
	icon, w, h, err := NormalizeUIBitmap(b.Bytes(), true)
	if err != nil || w != 64 || h != 64 || len(icon) == 0 {
		t.Fatalf("icon %dx%d %v", w, h, err)
	}
	bomb := append([]byte{}, b.Bytes()...)
	binary.BigEndian.PutUint32(bomb[16:20], 10000)
	binary.BigEndian.PutUint32(bomb[20:24], 10000)
	binary.BigEndian.PutUint32(bomb[29:33], crc32.ChecksumIEEE(bomb[12:29]))
	if _, _, _, err := NormalizeUIBitmap(bomb, false); !errors.Is(err, ErrImageDimensions) {
		t.Fatalf("pixel bomb: %v", err)
	}
	if _, _, _, err := NormalizeUIBitmap([]byte(`<svg xmlns="http://www.w3.org/2000/svg"/>`), false); !errors.Is(err, ErrImageFormat) {
		t.Fatalf("SVG: %v", err)
	}
}
