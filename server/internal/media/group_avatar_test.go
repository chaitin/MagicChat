package media

import (
	"bytes"
	"image"
	"testing"

	"github.com/chai2010/webp"
)

func TestGroupAvatarCorruptTile(t *testing.T) {
	var buf bytes.Buffer
	if err := webp.Encode(&buf, image.NewGray(image.Rect(0, 0, 32, 32)), nil); err != nil {
		t.Fatal(err)
	}
	calls := 0
	result, err := GroupAvatar([][]byte{buf.Bytes(), []byte("broken")}, func() ([]byte, error) {
		calls++
		return buf.Bytes(), nil
	})
	if err != nil || calls != 1 || len(result) == 0 {
		t.Fatal(err, calls)
	}
}
