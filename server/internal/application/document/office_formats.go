package document

import (
	_ "embed"
	"strings"

	"app/internal/store"
)

// OfficeFormat describes the provider format families. Imports retain their
// original bytes; the independent editor owns conversion and durable saves.
type OfficeFormat struct {
	Extension    string `json:"extension"`
	DocumentType string `json:"document_type"`
	EditorType   string `json:"editor_type"`
	StorageType  string `json:"storage_type"`
	Editable     bool   `json:"editable"`
}

var officeFormatGroups = []struct {
	extensions, kind, editor, storage string
	editable                          bool
}{
	{"doc docx odt gdoc txt rtf mht htm html mhtml epub docm dot dotm dotx fodt ott fb2 xml oform docxf sxw stw wps wpt pages hwp hwpx md hml", "document", "word", "docx", true},
	{"xls xlsx ods csv tsv gsheet xlsm xlt xltm xltx fods ots xlsb sxc et ett numbers", "spreadsheet", "cell", "xlsx", true},
	{"pps ppsx ppt pptx odp gslides pot potm potx ppsm pptm fodp otp sxi dps dpt key odg", "presentation", "slide", "pptx", true},
	{"pdf djvu xps oxps", "pdf", "pdf", "pdf", true},
	{"vsdx vssx vstx vsdm vssm vstm", "diagram", "diagram", "vsdx", false},
}

func OfficeFormats() []OfficeFormat {
	var result []OfficeFormat
	for _, group := range officeFormatGroups {
		for _, ext := range strings.Fields(group.extensions) {
			storage := group.storage
			if ext == "md" {
				result = append(result, OfficeFormat{ext, "markdown", "", "md", true})
				continue
			}
			if group.kind == "diagram" {
				storage = ext
			}
			result = append(result, OfficeFormat{ext, group.kind, group.editor, storage, group.editable})
		}
	}
	return result
}
func officeFormat(ext string) (OfficeFormat, bool) {
	for _, f := range OfficeFormats() {
		if f.Extension == strings.ToLower(ext) {
			return f, true
		}
	}
	return OfficeFormat{}, false
}
func documentFileType(doc store.Document) string {
	if doc.FileType != "" {
		return doc.FileType
	}
	return "docx"
}
func defaultFileType(kind string) string {
	switch kind {
	case "spreadsheet":
		return "xlsx"
	case "presentation":
		return "pptx"
	case "pdf":
		return "pdf"
	case "diagram":
		return "vsdx"
	default:
		return "docx"
	}
}
func officeFileName(title, ext string) string { return strings.TrimSuffix(title, "."+ext) + "." + ext }

//go:embed templates/blank.xlsx
var blankXLSX []byte

//go:embed templates/blank.pptx
var blankPPTX []byte

func blankOffice(ext string) ([]byte, error) {
	switch ext {
	case "xlsx":
		return blankXLSX, nil
	case "pptx":
		return blankPPTX, nil
	}
	return nil, invalid("该格式请通过上传文件创建", nil)
}

func (s *ExternalDocumentService) Capabilities() map[string]any {
	if s == nil {
		return map[string]any{"formats": OfficeFormats(), "enabled": false}
	}
	return map[string]any{"formats": OfficeFormats(), "enabled": s.Configured(), "editor_url": s.cfg.ExternalURL, "provider": "external", "max_document_bytes": s.cfg.MaxDocumentBytes, "remote_auth": false}
}
