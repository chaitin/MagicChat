package media

import (
	"bytes"
	"errors"
	"image"
	"image/color"
	"image/draw"

	"github.com/chai2010/webp"
	xdraw "golang.org/x/image/draw"
	decoder "golang.org/x/image/webp"
)

func avatarTile(n, i int) image.Rectangle {
	cols, size := 3, 77
	if n <= 4 {
		cols, size = 2, 118
	}
	if n == 1 {
		cols = 1
	}
	rows := (n + cols - 1) / cols
	step := size + 4
	rowCols := min(cols, n-i/cols*cols)
	x := (256-rowCols*step+4)/2 + i%cols*step
	y := (256-rows*step+4)/2 + i/cols*step
	return image.Rect(x, y, x+size, y+size)
}

func decodeTile(data []byte) (image.Image, error) {
	cfg, err := decoder.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width > 4096 || cfg.Height > 4096 {
		return nil, errors.New("invalid member avatar")
	}
	return decoder.Decode(bytes.NewReader(data))
}

func GroupAvatar(parts [][]byte, fallback func() ([]byte, error)) ([]byte, error) {
	if len(parts) < 1 || len(parts) > 9 {
		return nil, errors.New("group avatar needs 1-9 images")
	}
	dst := image.NewRGBA(image.Rect(0, 0, 256, 256))
	// 与移动端透明头像底色一致：白色混入 20% 品牌绿（#07C160）。
	draw.Draw(dst, dst.Bounds(), image.NewUniform(color.RGBA{R: 205, G: 243, B: 223, A: 255}), image.Point{}, draw.Src)
	for i, data := range parts {
		src, err := decodeTile(data)
		if err != nil {
			data, err = fallback()
			if err == nil {
				src, err = decodeTile(data)
			}
		}
		if err != nil {
			return nil, err
		}
		r := avatarTile(len(parts), i)
		size := r.Dx()
		width, height := src.Bounds().Dx(), src.Bounds().Dy()
		side := min(width, height)
		crop := image.Rect(0, 0, side, side).Add(image.Pt((width-side)/2, (height-side)/2))
		mask := image.NewAlpha(image.Rect(0, 0, size, size))
		draw.Draw(mask, mask.Bounds(), image.Opaque, image.Point{}, draw.Src)
		for x := 0; x < 4; x++ {
			for y := 0; y < 4; y++ {
				if (7-2*x)*(7-2*x)+(7-2*y)*(7-2*y) > 64 {
					for _, a := range []int{x, size - 1 - x} {
						for _, b := range []int{y, size - 1 - y} {
							mask.SetAlpha(a, b, color.Alpha{})
						}
					}
				}
			}
		}
		tile := image.NewRGBA(mask.Bounds())
		xdraw.CatmullRom.Scale(tile, tile.Bounds(), src, crop, draw.Src, nil)
		draw.DrawMask(dst, r, tile, image.Point{}, mask, image.Point{}, draw.Over)
	}
	var out bytes.Buffer
	err := webp.Encode(&out, dst, &webp.Options{Quality: 90})
	return out.Bytes(), err
}
