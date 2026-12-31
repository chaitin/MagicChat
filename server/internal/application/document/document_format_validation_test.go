package document

import (
	"archive/zip"
	"bytes"
	"fmt"
	"io"
	"path"
	"strings"
	"unicode/utf8"
)

func validateOfficeFile(data []byte, ext string) error {
	if len(data) == 0 {
		return fmt.Errorf("empty document")
	}
	if ext == "md" {
		if !utf8.Valid(data) {
			return fmt.Errorf("invalid UTF-8 Markdown")
		}
		return nil
	}
	if ext == "pdf" {
		if !bytes.HasPrefix(data, []byte("%PDF-")) {
			return fmt.Errorf("invalid PDF")
		}
		return nil
	}
	if strings.HasPrefix(ext, "vs") {
		ext = "vsdx"
	}
	required := map[string]string{"xlsx": "xl/workbook.xml", "pptx": "ppt/presentation.xml", "vsdx": "visio/document.xml"}[ext]
	if required == "" {
		return fmt.Errorf("unsupported storage format %s", ext)
	}
	r, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return err
	}
	if len(r.File) > 2000 {
		return fmt.Errorf("too many package entries")
	}
	found := map[string]bool{}
	var total uint64
	for _, f := range r.File {
		total += f.UncompressedSize64
		if f.Flags&1 != 0 || path.IsAbs(f.Name) || strings.Contains(f.Name, "..") || found[f.Name] || total > 200<<20 || f.UncompressedSize64 > 100<<20 {
			return fmt.Errorf("invalid document package")
		}
		found[f.Name] = true
		b, e := f.Open()
		if e != nil {
			return e
		}
		_, e = io.Copy(io.Discard, io.LimitReader(b, 100<<20+1))
		b.Close()
		if e != nil {
			return e
		}
	}
	if !found["[Content_Types].xml"] || !found["_rels/.rels"] || !found[required] {
		return fmt.Errorf("missing %s package parts", ext)
	}
	return nil
}
