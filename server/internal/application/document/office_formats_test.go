package document

import (
	"strings"
	"testing"
)

func TestOfficeFormatsMatchPublicFamilies(t *testing.T) {
	seen := map[string]bool{}
	for _, f := range OfficeFormats() {
		if seen[f.Extension] {
			t.Fatal("duplicate format", f.Extension)
		}
		seen[f.Extension] = true
		if f.EditorType != "" && !strings.Contains("word cell slide pdf diagram", f.EditorType) {
			t.Fatal(f)
		}
	}
	for _, ext := range []string{"doc", "odt", "xlsx", "csv", "pptx", "odp", "pdf", "xps", "djvu", "vsdx", "vssm", "md", "pages", "numbers", "key"} {
		if !seen[ext] {
			t.Fatal("missing format", ext)
		}
	}
	if err := validateOfficeFile(blankXLSX, "pptx"); err == nil {
		t.Fatal("wrong OOXML family accepted")
	}
}
