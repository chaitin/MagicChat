package media

import (
	"encoding/binary"
	"errors"
	"image"
	"image/draw"

	"github.com/chai2010/webp"
)

const MaxStickerAnimationPixels = 32 << 20
const StickerThumbnailEdge = 128

var ErrStickerAnimationTooLarge = errors.New("sticker animation exceeds decoded pixel limit")

// WebPDimensions 只看文件头。对直接公开的文件还需检查整个容器和每帧实际编码的尺寸。
func ValidateStickerWebP(data []byte) error {
	return inspectSticker(data, nil)
}

// 返回 nil 表示原图是小静图，可直接复用。校验和选封面只解码一次。
func StickerThumbnail(data []byte) ([]byte, error) {
	var poster stickerPoster
	if err := inspectSticker(data, &poster); err != nil || poster.image == nil {
		return nil, err
	}
	scaled := resizeImageToMaxDimension(poster.image, StickerThumbnailEdge)
	// libwebp 读写的是非预乘通道。缩放时使用 Go 的预乘颜色，编码前还原透明边缘。
	straight := image.NewNRGBA(scaled.Bounds())
	draw.Draw(straight, straight.Bounds(), scaled, image.Point{}, draw.Src)
	pixels := &image.RGBA{Pix: straight.Pix, Stride: straight.Stride, Rect: straight.Rect}
	thumb, err := webp.EncodeRGBA(pixels, 85)
	if err != nil {
		return nil, ErrImageWebPEncoding
	}
	return thumb, nil
}

type stickerPoster struct {
	canvas, image *image.NRGBA
	opacity, best int
}

// 用透明度加权，避免把淡入动画中几乎透明的像素当作完整画面。
func alphaSum(canvas *image.NRGBA, rect image.Rectangle) int {
	total := 0
	for y := rect.Min.Y; y < rect.Max.Y; y++ {
		start := canvas.PixOffset(rect.Min.X, y)
		for i := start + 3; i < start+rect.Dx()*4; i += 4 {
			total += int(canvas.Pix[i])
		}
	}
	return total
}

func (p *stickerPoster) consider(bounds, rect image.Rectangle, frame *image.NRGBA, flags byte) {
	if p.image != nil && p.canvas == nil {
		return // 首帧足够清晰，后续只做常规校验。
	}
	if p.canvas == nil {
		p.canvas = image.NewNRGBA(bounds)
	}
	// ANMF 可能是增量矩形。按混合与处置标记还原画布，仅计算变化区域的权重。
	op := draw.Over
	if flags&2 != 0 {
		op = draw.Src
	}
	p.opacity -= alphaSum(p.canvas, rect)
	draw.Draw(p.canvas, rect, frame, image.Point{}, op)
	updated := alphaSum(p.canvas, rect)
	p.opacity += updated
	if p.image == nil {
		if p.opacity*20 >= bounds.Dx()*bounds.Dy()*255 {
			p.image, p.canvas = p.canvas, nil
			return
		}
		p.image = image.NewNRGBA(bounds)
	}
	// 稀疏首帧改选更清晰的画面；微小增量不反复复制整张画布。
	if p.opacity > p.best+p.best/100 {
		copy(p.image.Pix, p.canvas.Pix)
		p.best = p.opacity
	}
	if flags&1 != 0 {
		draw.Draw(p.canvas, rect, image.Transparent, image.Point{}, draw.Src)
		p.opacity -= updated
	}
}

func inspectSticker(data []byte, poster *stickerPoster) error {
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
			frame := decodeAnimationFrame(payload[16:], fw, fh)
			if frame == nil {
				return ErrImageFormat
			}
			if poster != nil {
				poster.consider(image.Rect(0, 0, w, h), image.Rect(x, y, x+fw, y+fh), frame, payload[15])
			}
			frames++
		case "VP8 ", "VP8L":
			if animated || frames != 0 {
				return ErrImageFormat
			}
			frame := decodeWebPFrame(rest[:len(rest)-len(next)], data, w, h)
			if frame == nil {
				return ErrImageFormat
			}
			if poster != nil && max(w, h) > StickerThumbnailEdge {
				poster.image = frame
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

func decodeAnimationFrame(chunks []byte, w, h int) *image.NRGBA {
	tag, _, next, ok := webpChunk(chunks)
	if !ok {
		return nil
	}
	imageData := chunks
	if tag == "ALPH" {
		// GetInfo 只读取有限头部，透明通道可能比它大；尺寸必须从随后的图像块读取。
		imageData = next
		tag, _, next, ok = webpChunk(next)
		if !ok || tag != "VP8 " {
			return nil
		}
	}
	if len(next) != 0 || (tag != "VP8 " && tag != "VP8L") {
		return nil
	}
	return decodeWebPFrame(imageData, chunks, w, h)
}

func decodeWebPFrame(imageData, data []byte, w, h int) *image.NRGBA {
	width, height, _, err := webp.GetInfo(imageData)
	if err != nil || width != w || height != h {
		return nil
	}
	img, err := webp.DecodeRGBA(data)
	if err != nil {
		return nil
	}
	return &image.NRGBA{Pix: img.Pix, Stride: img.Stride, Rect: img.Rect}
}
