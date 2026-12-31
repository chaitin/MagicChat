package media

import (
	"bytes"
	"image"
	"image/png"
	"runtime"
	"testing"
	"time"
)

func TestUIBitmapLoad(t *testing.T) {
	if testing.Short() {
		t.Skip("media workload")
	}
	var input bytes.Buffer
	if err := png.Encode(&input, image.NewRGBA(image.Rect(0, 0, 4000, 4000))); err != nil {
		t.Fatal(err)
	}
	runtime.GC()
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	start := time.Now()
	for i := 0; i < 3; i++ {
		out, w, h, err := NormalizeUIBitmap(input.Bytes(), false)
		if err != nil || w != 4000 || h != 4000 || len(out) == 0 {
			t.Fatalf("decode %d: %dx%d %v", i, w, h, err)
		}
	}
	runtime.ReadMemStats(&after)
	t.Logf("three 16MP decode/re-encode attempts: elapsed=%s inputBytes=%d allocatedBytes=%d heapBytes=%d", time.Since(start), input.Len(), after.TotalAlloc-before.TotalAlloc, after.HeapAlloc)
}
