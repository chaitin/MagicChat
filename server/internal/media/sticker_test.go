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
