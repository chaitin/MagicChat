package client

import (
	"bytes"
	"io"
	"os"
)

// Stage a complete response before sending headers. A slow reader must not
// hold a database transaction, and a late query error must not advance cursors.
type syncBuffer struct {
	memory bytes.Buffer
	file   *os.File
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	if b.file == nil && b.memory.Len()+len(p) <= maxSyncBytes {
		return b.memory.Write(p)
	}
	if b.file == nil {
		file, err := os.CreateTemp("", "sync-messages-*")
		if err != nil {
			return 0, err
		}
		b.file = file
		// The server runs on Linux. Unlink immediately so no message data is
		// addressable by name and a process exit also frees the scratch file.
		if err := os.Remove(file.Name()); err != nil {
			return 0, err
		}
		if _, err := b.memory.WriteTo(file); err != nil {
			return 0, err
		}
		b.memory = bytes.Buffer{}
	}
	return b.file.Write(p)
}

func (b *syncBuffer) reader() (io.Reader, error) {
	if b.file == nil {
		return &b.memory, nil
	}
	_, err := b.file.Seek(0, io.SeekStart)
	return b.file, err
}

func (b *syncBuffer) close() {
	if b.file != nil {
		_ = b.file.Close()
	}
}
