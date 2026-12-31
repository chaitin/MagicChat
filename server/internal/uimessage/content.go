package uimessage

import (
	"encoding/json"
	"fmt"
	"strings"

	"app/internal/messageformat"
	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	"github.com/yuin/goldmark/text"
)

var markdown = goldmark.New(goldmark.WithExtensions(extension.Table, extension.Strikethrough))

func validateMarkdown(value, path string, nodes *int) error {
	source := []byte(value)
	document := markdown.Parser().Parse(text.NewReader(source))
	depth := 0
	return ast.Walk(document, func(node ast.Node, entering bool) (ast.WalkStatus, error) {
		// Count semantic elements, not parser-dependent text fragments. The
		// character budget bounds text; markdown-it also omits its inline and
		// table-section wrappers from this shared complexity model.
		if node.Kind() == ast.KindText || node.Kind() == ast.KindString {
			return ast.WalkContinue, nil
		}
		if !entering {
			depth--
			return ast.WalkContinue, nil
		}
		depth++
		*nodes++
		if depth > 16 || *nodes > 1000 {
			return ast.WalkStop, invalid(path, "Markdown 复杂度超限")
		}
		switch n := node.(type) {
		case *ast.RawHTML, *ast.HTMLBlock, *ast.Image, *ast.AutoLink:
			return ast.WalkStop, invalid(path, "Markdown 不支持 HTML、图片或自动链接")
		case *ast.Link:
			if err := ValidateURL(string(n.Destination)); err != nil {
				return ast.WalkStop, invalid(path, err.Error())
			}
		}
		return ast.WalkContinue, nil
	})
}

// Walk visits leaves in display order, never interpreting content as a mention.
func (body *Body) Walk(visit func(*Block) error) error {
	for i := range body.Blocks {
		b := &body.Blocks[i]
		if b.Type == "row" {
			for j := range b.Items {
				if err := visit(&b.Items[j]); err != nil {
					return err
				}
			}
		} else if err := visit(b); err != nil {
			return err
		}
	}
	return nil
}

func (body Body) Choice() *Block {
	var found *Block
	_ = body.Walk(func(b *Block) error {
		if b.Type == "choice" {
			found = b
		}
		return nil
	})
	return found
}

// PublicText is used for copy/export and the full search projection. It excludes
// answers, internal identifiers and every attachment/source URL.
func (body Body) PublicText(includeTargets bool) (string, error) {
	var parts []string
	err := body.Walk(func(b *Block) error {
		switch b.Type {
		case "text":
			parts = append(parts, b.Text)
		case "markdown":
			plain, err := messageformat.MarkdownPlainText(b.Text)
			if err != nil {
				return err
			}
			parts = append(parts, plain)
			if includeTargets {
				source := []byte(b.Text)
				document := markdown.Parser().Parse(text.NewReader(source))
				_ = ast.Walk(document, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
					if link, ok := n.(*ast.Link); ok && entering {
						parts = append(parts, string(link.Destination))
					}
					return ast.WalkContinue, nil
				})
			}
		case "image":
			parts = append(parts, b.Alt)
		case "link", "button":
			parts = append(parts, b.Title)
			if includeTargets {
				parts = append(parts, b.URL)
			}
		case "choice":
			parts = append(parts, b.Title)
			for _, option := range b.Options {
				parts = append(parts, option.Label)
			}
		default:
			return fmt.Errorf("unknown ui component")
		}
		return nil
	})
	return strings.Join(parts, "\n"), err
}

func (body Body) Summary() (string, error) {
	plain, err := body.PublicText(false)
	if err != nil {
		return "", err
	}
	plain = strings.Join(strings.Fields(plain), " ")
	if plain == "" {
		return "", invalid("blocks", "必须包含可读文字")
	}
	runes := []rune(plain)
	if len(runes) > 500 {
		plain = string(runes[:500])
	}
	return plain, nil
}

func (body Body) MarshalStored() (json.RawMessage, error) {
	body.Version = Version
	raw, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	if _, err = ParseStored(raw); err != nil {
		return nil, err
	}
	return raw, nil
}

// StaticCopy deliberately erases the entire interactive definition. The source
// application identity is retained by the enclosing forward attribution.
func (body Body) StaticCopy() (Body, error) {
	// Copy the tree so conversion cannot mutate the source used by other targets.
	raw, err := json.Marshal(body)
	if err != nil {
		return Body{}, err
	}
	var result Body
	if err := json.Unmarshal(raw, &result); err != nil {
		return Body{}, err
	}
	err = result.Walk(func(b *Block) error {
		if b.Type != "choice" {
			return nil
		}
		mode := "单选"
		if b.Selection == "multiple" {
			mode = "多选"
		}
		lines := []string{b.Title + "（" + mode + "）"}
		for _, option := range b.Options {
			lines = append(lines, "• "+option.Label)
		}
		*b = Block{Type: "text", Text: strings.Join(lines, "\n")}
		return nil
	})
	return result, err
}

func (body Body) MarshalSendCopy() (json.RawMessage, error) { return json.Marshal(body) }

func (body *Body) WalkPaths(visit func(*Block, string) error) error {
	for i := range body.Blocks {
		b := &body.Blocks[i]
		path := fmt.Sprintf("blocks[%d]", i)
		if b.Type == "row" {
			for j := range b.Items {
				if err := visit(&b.Items[j], fmt.Sprintf("%s.items[%d]", path, j)); err != nil {
					return err
				}
			}
		} else if err := visit(b, path); err != nil {
			return err
		}
	}
	return nil
}
