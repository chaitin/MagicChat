package media

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"github.com/HugoSmits86/nativewebp"
	"image"
	"image/png"

	xdraw "golang.org/x/image/draw"
)

// NormalizeUIBitmap checks dimensions and frame markers before allocating pixel
// buffers. Only static PNG/JPEG/WebP are admitted; output is re-encoded WebP.
func NormalizeUIBitmap(content []byte, icon bool) ([]byte, int, int, error) {
	config, format, err := image.DecodeConfig(bytes.NewReader(content))
	width, height := config.Width, config.Height
	if err != nil {
		width, height, err = WebPDimensions(content)
		format = "webp"
	}
	if err != nil || (format != "png" && format != "jpeg" && format != "webp") {
		return nil, 0, 0, ErrImageFormat
	}
	if width <= 0 || height <= 0 || width > 16000000 || height > 16000000 || int64(width)*int64(height) > 16000000 || (icon && (width > 512 || height > 512)) {
		return nil, 0, 0, ErrImageDimensions
	}
	if format == "png" {
		for offset := 8; offset+12 <= len(content); {
			size := int64(binary.BigEndian.Uint32(content[offset : offset+4]))
			end := int64(offset) + 12 + size
			if end > int64(len(content)) {
				return nil, 0, 0, ErrImageFormat
			}
			if string(content[offset+4:offset+8]) == "acTL" {
				return nil, 0, 0, ErrImageFormat
			}
			offset = int(end)
		}
	}
	if format == "webp" {
		for offset := 12; offset+8 <= len(content); {
			size := int64(binary.LittleEndian.Uint32(content[offset+4 : offset+8]))
			end := int64(offset) + 8 + size + (size % 2)
			if end > int64(len(content)) {
				return nil, 0, 0, ErrImageFormat
			}
			kind := string(content[offset : offset+4])
			if kind == "ANIM" || kind == "ANMF" {
				return nil, 0, 0, ErrImageFormat
			}
			offset = int(end)
		}
	}
	if icon {
		// Decode the bounded image once, then pad its aspect ratio into a 64px square.
		img, _, err := image.Decode(bytes.NewReader(content))
		if err != nil { // the shared converter also handles native WebP decoding
			encoded, _, _, e := ConvertImageToWebP(content, 64, 80)
			if e != nil {
				return nil, 0, 0, e
			}
			return normalizeUIWebPIcon(encoded)
		}
		return encodeUIIcon(img)
	}
	encoded, w, h, err := ConvertImageToWebP(content, 4096, 80)
	if err == nil && len(encoded) > 5<<20 {
		return nil, 0, 0, fmt.Errorf("%w: encoded image exceeds 5 MiB", ErrImageDimensions)
	}
	return encoded, w, h, err
}
func encodeUIIcon(img image.Image) ([]byte, int, int, error) {
	target := image.NewRGBA(image.Rect(0, 0, 64, 64))
	small := resizeImageToMaxDimension(img, 64)
	w, h := imageDimensions(small)
	rect := image.Rect((64-w)/2, (64-h)/2, (64-w)/2+w, (64-h)/2+h)
	xdraw.CatmullRom.Scale(target, rect, small, small.Bounds(), xdraw.Over, nil)
	var pngBuffer bytes.Buffer
	if err := png.Encode(&pngBuffer, target); err != nil {
		return nil, 0, 0, err
	}
	return ConvertImageToWebP(pngBuffer.Bytes(), 64, 80)
}

func normalizeUIWebPIcon(content []byte) ([]byte, int, int, error) {
	img, err := nativewebp.Decode(bytes.NewReader(content))
	if err != nil {
		return nil, 0, 0, ErrImageFormat
	}
	return encodeUIIcon(img)
}
