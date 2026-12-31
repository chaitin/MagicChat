// Package documentformat describes document notification presentation, not access.
package documentformat

import "strings"

func Normalize(format string) string {
	return strings.TrimPrefix(strings.ToLower(strings.TrimSpace(format)), ".")
}

func Label(format, source string) (string, bool) {
	if source != "" && source != "native" && source != "upload" {
		return "", false
	}
	format = Normalize(format)
	switch format {
	case "rich", "document":
		if source == "upload" {
			return "Word 文档", true
		}
		return "在线文档", true
	case "docx":
		if source == "native" {
			return "在线文档", true
		}
		return "Word 文档", true
	case "spreadsheet":
		if source == "upload" {
			return "Excel 表格", true
		}
		return "在线表格", true
	case "xlsx":
		if source == "native" {
			return "在线表格", true
		}
		return "Excel 表格", true
	case "presentation":
		if source == "upload" {
			return "PowerPoint 演示文稿", true
		}
		return "在线幻灯片", true
	case "pptx":
		if source == "native" {
			return "在线幻灯片", true
		}
		return "PowerPoint 演示文稿", true
	case "md", "markdown":
		return "Markdown 文档", true
	case "pdf":
		return "PDF 文档", true
	case "diagram":
		return "图表文档", true
	default:
		return "", false
	}
}
