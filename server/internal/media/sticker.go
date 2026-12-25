package media

import (
	"encoding/binary"
	"errors"

	"github.com/chai2010/webp"
)

const MaxStickerAnimationPixels = 32 << 20

var ErrStickerAnimationTooLarge = errors.New("sticker animation exceeds decoded pixel limit")

// WebPDimensions 只看文件头。对直接公开的文件还需检查整个容器和每帧实际编码的尺寸。
func ValidateStickerWebP(data []byte) error {
	w, h, err := WebPDimensions(data)
	if err != nil || w < 1 || h < 1 || w > 512 || h > 512 || int(binary.LittleEndian.Uint32(data[4:8])) != len(data)-8 {
		return ErrImageFormat
	}
	animated := false
	animHeader := false
	frames := 0
	// 限制高度可压缩的动图在单次上传中消耗的总解码量，逐帧释放。
	remainingPixels := MaxStickerAnimationPixels
	for rest := data[12:]; len(rest) > 0; {
		tag, payload, next, ok := webpChunk(rest)
		if !ok {
			return ErrImageFormat
		}
		switch tag {
		case "VP8X":
			if len(rest) != len(data)-12 || len(payload) != 10 {
				return ErrImageFormat
			}
			animated = payload[0]&2 != 0
		case "ANIM":
			if !animated || animHeader || len(payload) != 6 {
				return ErrImageFormat
			}
			animHeader = true
		case "ANMF":
			if !animHeader || len(payload) < 16 {
				return ErrImageFormat
			}
			x, y := 2*le24(payload), 2*le24(payload[3:])
			fw, fh := 1+le24(payload[6:]), 1+le24(payload[9:])
			if x+fw > w || y+fh > h {
				return ErrImageFormat
			}
			remainingPixels -= fw * fh
			if remainingPixels < 0 {
				return ErrStickerAnimationTooLarge
			}
			if !validWebPFrame(payload[16:], fw, fh) {
				return ErrImageFormat
			}
			frames++
		case "VP8 ", "VP8L":
			if animated || frames != 0 || !decodeWebPFrame(rest[:len(rest)-len(next)], data, w, h) {
				return ErrImageFormat
			}
			frames++
		case "ALPH":
			if animated || frames != 0 || len(next) < 8 || string(next[:4]) != "VP8 " {
				return ErrImageFormat
			}
		case "ICCP", "EXIF", "XMP ":
		default:
			return ErrImageFormat
		}
		rest = next
	}
	if frames == 0 {
		return ErrImageFormat
	}
	return nil
}

func webpChunk(data []byte) (string, []byte, []byte, bool) {
	if len(data) < 8 {
		return "", nil, nil, false
	}
	size := uint64(binary.LittleEndian.Uint32(data[4:8]))
	end := 8 + size + (size & 1)
	if end > uint64(len(data)) {
		return "", nil, nil, false
	}
	return string(data[:4]), data[8 : 8+size], data[end:], true
}

func le24(data []byte) int { return int(data[0]) | int(data[1])<<8 | int(data[2])<<16 }

func validWebPFrame(chunks []byte, w, h int) bool {
	tag, _, next, ok := webpChunk(chunks)
	if !ok {
		return false
	}
	imageData := chunks
	if tag == "ALPH" {
		// GetInfo 只读取有限头部，透明通道可能比它大；尺寸必须从随后的图像块读取。
		imageData = next
		tag, _, next, ok = webpChunk(next)
		if !ok || tag != "VP8 " {
			return false
		}
	}
	if len(next) != 0 || (tag != "VP8 " && tag != "VP8L") {
		return false
	}
	return decodeWebPFrame(imageData, chunks, w, h)
}

func decodeWebPFrame(imageData, data []byte, w, h int) bool {
	width, height, _, err := webp.GetInfo(imageData)
	if err != nil || width != w || height != h {
		return false
	}
	_, err = webp.DecodeRGBA(data)
	return err == nil
}
