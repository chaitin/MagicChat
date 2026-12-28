package media

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"testing"

	"github.com/HugoSmits86/nativewebp"
	"github.com/chai2010/webp"
)

func TestValidateStickerWebP(t *testing.T) {
	img := image.NewNRGBA(image.Rect(0, 0, 512, 16))
	img.Set(0, 0, color.NRGBA{255, 10, 10, 127})
	var static, animated bytes.Buffer
	if err := webp.Encode(&static, img, nil); err != nil {
		t.Fatal(err)
	}
	if err := nativewebp.EncodeAll(&animated, &nativewebp.Animation{
		Images: []image.Image{img, img}, Durations: []uint{100, 100}, Disposals: []uint{0, 0},
	}, nil); err != nil {
		t.Fatal(err)
	}
	for name, data := range map[string][]byte{"透明静态图": static.Bytes(), "动图": animated.Bytes()} {
		if err := ValidateStickerWebP(data); err != nil {
			t.Errorf("应支持%s: %v", name, err)
		}
		if ValidateStickerWebP(data[:len(data)-1]) != ErrImageFormat {
			t.Errorf("不应接受截断的%s", name)
		}
	}
	corrupt := bytes.Clone(animated.Bytes())
	last := bytes.LastIndex(corrupt, []byte("ANMF"))
	// 第二帧偏移超出画布，仅验证 VP8X 或首帧无法发现。
	corrupt[last+8] = 1
	if ValidateStickerWebP(corrupt) != ErrImageFormat {
		t.Error("未检出越界的动画帧")
	}
	bad := bytes.Clone(static.Bytes())
	binary.LittleEndian.PutUint32(bad[4:8], 1)
	if ValidateStickerWebP(bad) != ErrImageFormat {
		t.Error("接受了错误的 RIFF 长度")
	}
	for _, b := range []image.Rectangle{image.Rect(0, 0, 513, 1), image.Rect(0, 0, 1, 513)} {
		var buf bytes.Buffer
		if err := webp.Encode(&buf, image.NewNRGBA(b), nil); err != nil {
			t.Fatal(err)
		}
		if ValidateStickerWebP(buf.Bytes()) != ErrImageFormat {
			t.Fatalf("接受了超限尺寸 %v", b)
		}
	}
}
func TestStickerThumbnailPreservesFrameOffsetAndAlpha(t *testing.T) {
	first := image.NewNRGBA(image.Rect(0, 0, 8, 8))
	first.Set(2, 3, color.NRGBA{R: 255, A: 127})
	var buf bytes.Buffer
	if err := nativewebp.EncodeAll(&buf, &nativewebp.Animation{Images: []image.Image{first}, Durations: []uint{40}, Disposals: []uint{0}}, nil); err != nil {
		t.Fatal(err)
	}
	raw := buf.Bytes()
	// 将首帧放在透明 16×16 画布的 (4,2)，模拟局部帧压缩。
	raw[24], raw[27] = 15, 15
	frame := bytes.Index(raw, []byte("ANMF")) + 8
	raw[frame], raw[frame+3] = 2, 1
	thumb, err := StickerThumbnail(raw)
	if err != nil {
		t.Fatal(err)
	}
	img, err := webp.DecodeRGBA(thumb)
	if err != nil {
		t.Fatal(err)
	}
	if img.Bounds() != image.Rect(0, 0, 16, 16) || img.RGBAAt(6, 5).A != 127 || img.RGBAAt(2, 3).A != 0 {
		t.Fatal("首帧坐标或透明通道错误")
	}
}
func TestStickerPosterSkipsSparseIntroButKeepsVisibleFirstFrame(t *testing.T) {
	canvas := image.Rect(0, 0, 16, 16)
	blank := image.NewNRGBA(canvas)
	dot := image.NewNRGBA(canvas)
	dot.Set(2, 2, color.White)
	visible := image.NewNRGBA(canvas)
	for y := 0; y < 8; y++ {
		for x := 0; x < 8; x++ {
			visible.Set(x, y, color.White)
		}
	}
	full := image.NewNRGBA(canvas)
	for i := range full.Pix {
		full.Pix[i] = 255
	}
	for _, tc := range []struct {
		name   string
		frames []image.Image
		want   int
	}{
		{"透明开头", []image.Image{blank, dot, visible}, 64},
		{"稀疏开头", []image.Image{dot, visible, full}, 256},
		{"首帧已清晰", []image.Image{visible, full, blank}, 64},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var buf bytes.Buffer
			if err := nativewebp.EncodeAll(&buf, &nativewebp.Animation{Images: tc.frames, Durations: []uint{40, 40, 40}, Disposals: []uint{1, 1, 1}}, nil); err != nil {
				t.Fatal(err)
			}
			thumb, err := StickerThumbnail(buf.Bytes())
			if err != nil {
				t.Fatal(err)
			}
			img, err := webp.DecodeRGBA(thumb)
			if err != nil {
				t.Fatal(err)
			}
			total := 0
			for i := 3; i < len(img.Pix); i += 4 {
				total += int(img.Pix[i])
			}
			if total != tc.want*255 {
				t.Fatalf("封面透明度总量 %d，预期 %d", total, tc.want*255)
			}
		})
	}
}
