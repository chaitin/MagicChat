// Package uimessage owns the versioned application UI message contract. Senders
// supply URLs; only the server may construct the stored attachment references.
package uimessage

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"golang.org/x/net/idna"
)

const MaxBytes = 32 * 1024
const Version = 1
const MaxDisplayCharacters = 8000
const MaxImages = 3
const MaxIcons = 5
const MaxImageDownloadBytes int64 = 5 << 20
const MaxIconDownloadBytes int64 = 256 << 10
const MaxResourceDownloadBytes = MaxImages*MaxImageDownloadBytes + MaxIcons*MaxIconDownloadBytes

// StaticCopy can add four mode characters and three formatting characters per
// option to the one allowed choice. Senders never receive this storage reserve.
const StaticChoiceFormattingCharacters = 4 + 3*20

type Style struct {
	Accent  string `json:"accent,omitempty"`
	Density string `json:"density,omitempty"`
}
type Option struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Color string `json:"color,omitempty"`
}
type Block struct {
	Type       string   `json:"type"`
	Text       string   `json:"text,omitempty"`
	Align      string   `json:"align,omitempty"`
	Title      string   `json:"title,omitempty"`
	URL        string   `json:"url,omitempty"`
	Icon       string   `json:"icon,omitempty"`
	Alt        string   `json:"alt,omitempty"`
	FileID     string   `json:"file_id,omitempty"`
	IconFileID string   `json:"icon_file_id,omitempty"`
	Width      int      `json:"width,omitempty"`
	Height     int      `json:"height,omitempty"`
	Selection  string   `json:"selection,omitempty"`
	Layout     string   `json:"layout,omitempty"`
	SubmitMode string   `json:"submit_mode,omitempty"`
	Options    []Option `json:"options,omitempty"`
	Items      []Block  `json:"items,omitempty"`
}
type Body struct {
	Type    string  `json:"type"`
	Version int     `json:"version,omitempty"`
	Style   *Style  `json:"style,omitempty"`
	Blocks  []Block `json:"blocks"`
}

// ParseSend and ParseStored deliberately have different whitelists.
func ParseSend(raw json.RawMessage) (Body, error)   { return parse(raw, false) }
func ParseStored(raw json.RawMessage) (Body, error) { return parse(raw, true) }

func parse(raw json.RawMessage, stored bool) (Body, error) {
	if err := CheckJSON(raw); err != nil {
		return Body{}, err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil || fields == nil {
		return Body{}, invalid("message", "必须是对象")
	}
	allowed := "type blocks style"
	if stored {
		allowed += " version"
	}
	if err := checkFields(fields, allowed, "message"); err != nil {
		return Body{}, err
	}
	var body Body
	if err := json.Unmarshal(raw, &body); err != nil {
		return Body{}, invalid("message", "字段类型错误")
	}
	if body.Type != "ui" {
		return Body{}, invalid("type", "必须是 ui")
	}
	if stored && body.Version != Version {
		return Body{}, invalid("version", "不支持的存储版本")
	}
	if body.Style != nil {
		var style map[string]json.RawMessage
		_ = json.Unmarshal(fields["style"], &style)
		if err := checkFields(style, "accent density", "style"); err != nil {
			return Body{}, err
		}
		if (style["accent"] != nil && body.Style.Accent == "") || !oneOf(body.Style.Accent, "", "green", "blue", "purple", "amber", "neutral") {
			return Body{}, invalid("style.accent", "值无效")
		}
		if (style["density"] != nil && body.Style.Density == "") || !oneOf(body.Style.Density, "", "cozy", "compact") {
			return Body{}, invalid("style.density", "值无效")
		}
	}
	if len(body.Blocks) < 1 || len(body.Blocks) > 20 {
		return Body{}, invalid("blocks", "必须包含 1 到 20 项")
	}
	var blocks []json.RawMessage
	_ = json.Unmarshal(fields["blocks"], &blocks)
	budget := &limits{}
	for i, block := range blocks {
		if err := validateBlock(block, &body.Blocks[i], fmt.Sprintf("blocks[%d]", i), false, stored, budget); err != nil {
			return Body{}, err
		}
	}
	maxCharacters := MaxDisplayCharacters
	if stored && budget.choices == 0 {
		maxCharacters += StaticChoiceFormattingCharacters
	}
	if budget.components > 20 || budget.characters > maxCharacters || budget.images > MaxImages || budget.icons > MaxIcons || budget.choices > 1 {
		return Body{}, invalid("blocks", "超出组件、文字、图片、图标或选择数量限制")
	}
	if _, err := body.Summary(); err != nil {
		return Body{}, err
	}
	return body, nil
}

type limits struct{ components, characters, images, icons, choices, nodes int }

func validateBlock(raw json.RawMessage, b *Block, path string, inRow, stored bool, budget *limits) error {
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil || fields == nil {
		return invalid(path, "必须是组件对象")
	}
	budget.components++
	allowed := "type"
	switch b.Type {
	case "row":
		allowed += " items align"
		if inRow || len(b.Items) < 2 || len(b.Items) > 3 {
			return invalid(path+".items", "row 只支持一层及 2 到 3 个组件")
		}
		var items []json.RawMessage
		_ = json.Unmarshal(fields["items"], &items)
		for i := range items {
			if err := validateBlock(items[i], &b.Items[i], fmt.Sprintf("%s.items[%d]", path, i), true, stored, budget); err != nil {
				return err
			}
		}
	case "text", "markdown":
		allowed += " text align"
		if err := displayText(b.Text, path+".text", 5000, true, budget); err != nil {
			return err
		}
		if b.Type == "markdown" {
			if err := validateMarkdown(b.Text, path+".text", &budget.nodes); err != nil {
				return err
			}
		}
	case "image":
		allowed += " alt"
		budget.images++
		if err := displayText(b.Alt, path+".alt", 160, false, budget); err != nil {
			return err
		}
		if stored {
			allowed += " file_id width height"
			if !validFileID(b.FileID) || b.Width < 1 || b.Height < 1 || int64(b.Width)*int64(b.Height) > 16000000 {
				return invalid(path, "图片引用或尺寸无效")
			}
		} else {
			allowed += " url"
			if err := ValidateURL(b.URL); err != nil {
				return invalid(path+".url", err.Error())
			}
		}
	case "link", "button":
		allowed += " title url align"
		maxTitle := 80
		if b.Type == "button" {
			maxTitle = 24
		}
		if err := displayText(b.Title, path+".title", maxTitle, false, budget); err != nil {
			return err
		}
		if err := ValidateURL(b.URL); err != nil {
			return invalid(path+".url", err.Error())
		}
		if b.Type == "link" {
			if stored {
				allowed += " icon_file_id"
				if _, ok := fields["icon_file_id"]; ok {
					budget.icons++
					if !validFileID(b.IconFileID) {
						return invalid(path+".icon_file_id", "引用无效")
					}
				}
			} else {
				allowed += " icon"
				if _, ok := fields["icon"]; ok {
					budget.icons++
					if err := ValidateURL(b.Icon); err != nil {
						return invalid(path+".icon", err.Error())
					}
				}
			}
		}
	case "choice":
		allowed += " title selection options layout submit_mode"
		budget.choices++
		if err := displayText(b.Title, path+".title", 200, false, budget); err != nil {
			return err
		}
		if !oneOf(b.Selection, "single", "multiple") {
			return invalid(path+".selection", "必须是 single 或 multiple")
		}
		if (fields["layout"] != nil && b.Layout == "") || !oneOf(b.Layout, "", "row", "column") {
			return invalid(path+".layout", "必须是 row 或 column")
		}
		if (fields["submit_mode"] != nil && b.SubmitMode == "") || !oneOf(b.SubmitMode, "", "immediate", "confirm") || (b.Selection == "multiple" && b.SubmitMode == "immediate") {
			return invalid(path+".submit_mode", "必须是 confirm，单选也可使用 immediate")
		}
		if len(b.Options) < 2 || len(b.Options) > 20 {
			return invalid(path+".options", "必须包含 2 到 20 项")
		}
		var options []map[string]json.RawMessage
		_ = json.Unmarshal(fields["options"], &options)
		seen := map[string]bool{}
		for i, option := range b.Options {
			p := fmt.Sprintf("%s.options[%d]", path, i)
			if err := checkFields(options[i], "id label color", p); err != nil {
				return err
			}
			if (options[i]["color"] != nil && option.Color == "") || !oneOf(option.Color, "", "green", "blue", "purple", "amber", "red", "neutral") {
				return invalid(p+".color", "必须是 green、blue、purple、amber、red 或 neutral")
			}
			if !validOptionID(option.ID) || seen[option.ID] {
				return invalid(p+".id", "格式错误或重复")
			}
			seen[option.ID] = true
			if err := displayText(option.Label, p+".label", 200, false, budget); err != nil {
				return err
			}
		}
	default:
		return invalid(path+".type", "未知组件")
	}
	if err := checkFields(fields, allowed, path); err != nil {
		return err
	}
	if (fields["align"] != nil && b.Align == "") || !oneOf(b.Align, "", "left", "center", "right") {
		return invalid(path+".align", "值无效")
	}
	return nil
}

func displayText(value, path string, max int, multiline bool, budget *limits) error {
	count := utf8.RuneCountInString(value)
	if strings.TrimSpace(value) == "" || count > max {
		return invalid(path, fmt.Sprintf("必须为 1 到 %d 个字符的非空文字", max))
	}
	for _, r := range value {
		if (unicode.IsControl(r) && !(multiline && (r == '\n' || r == '\t'))) || r == '\u2028' || r == '\u2029' || (r >= '\u202a' && r <= '\u202e') || (r >= '\u2066' && r <= '\u2069') {
			return invalid(path, "包含禁止的控制字符")
		}
	}
	budget.characters += count
	return nil
}

// ValidateURL uses the same strict target grammar for all clickable components.
// Network resources additionally require checked public DNS and pinned dialing.
func ValidateURL(value string) error {
	if utf8.RuneCountInString(value) > 2048 || !strings.HasPrefix(value, "https://") {
		return fmt.Errorf("仅支持最长 2048 字符的 HTTPS 绝对地址")
	}
	for _, r := range value {
		if unicode.IsSpace(r) || unicode.IsControl(r) || r == '\\' || (r >= '\u202a' && r <= '\u202e') || (r >= '\u2066' && r <= '\u2069') {
			return fmt.Errorf("地址包含禁止字符")
		}
	}
	u, err := url.Parse(value)
	if err != nil || u.Opaque != "" || u.User != nil || u.Host == "" || u.Hostname() == "" {
		return fmt.Errorf("地址格式错误或包含身份凭据")
	}
	if _, ipErr := netip.ParseAddr(u.Hostname()); ipErr != nil {
		if _, err := idna.Lookup.ToASCII(u.Hostname()); err != nil {
			return fmt.Errorf("域名格式错误")
		}
	}
	if port := u.Port(); port != "" {
		n, err := strconv.Atoi(port)
		if err != nil || n < 1 || n > 65535 {
			return fmt.Errorf("端口无效")
		}
	}
	decoded, err := url.PathUnescape(value)
	if err != nil {
		return fmt.Errorf("地址转义无效")
	}
	for _, r := range decoded {
		if unicode.IsControl(r) || r == '\\' {
			return fmt.Errorf("地址包含禁止字符")
		}
	}
	return nil
}

func checkFields(fields map[string]json.RawMessage, allowed, path string) error {
	for name, raw := range fields {
		if !strings.Contains(" "+allowed+" ", " "+name+" ") {
			return invalid(path+"."+name, "未知字段")
		}
		if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
			return invalid(path+"."+name, "不能为 null")
		}
	}
	return nil
}
func oneOf(s string, values ...string) bool {
	for _, v := range values {
		if s == v {
			return true
		}
	}
	return false
}
func validOptionID(s string) bool {
	if s == "" || len(s) > 64 {
		return false
	}
	for _, r := range s {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '_' || r == '-') {
			return false
		}
	}
	return true
}
func validFileID(s string) bool         { id, err := uuid.Parse(s); return err == nil && id.String() == s }
func invalid(path, reason string) error { return fmt.Errorf("%s: %s", path, reason) }

// CheckJSON bounds parsing before allocating the body tree and rejects keys
// which encoding/json otherwise silently overwrites. Surrogate validation avoids
// accepting a different string after the decoder replaces malformed Unicode.
func CheckJSON(raw []byte) error {
	if len(raw) == 0 || len(raw) > MaxBytes || !utf8.Valid(raw) {
		return invalid("message", "无效 UTF-8 或消息超过 32 KiB")
	}
	if err := checkSurrogates(raw); err != nil {
		return err
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.UseNumber()
	var walk func(int, string) error
	walk = func(depth int, path string) error {
		token, err := d.Token()
		if err != nil {
			return invalid(path, "JSON 格式错误")
		}
		delim, ok := token.(json.Delim)
		if !ok {
			return nil
		}
		if depth >= 8 {
			return invalid(path, "JSON 深度超过 8")
		}
		switch delim {
		case '{':
			seen := map[string]bool{}
			for d.More() {
				key, err := d.Token()
				if err != nil {
					return invalid(path, "JSON 格式错误")
				}
				name, ok := key.(string)
				if !ok || seen[name] || oneOf(name, "__proto__", "prototype", "constructor") {
					return invalid(path, "重复或危险对象键")
				}
				seen[name] = true
				if err := walk(depth+1, path+"."+name); err != nil {
					return err
				}
			}
		case '[':
			for i := 0; d.More(); i++ {
				if err := walk(depth+1, fmt.Sprintf("%s[%d]", path, i)); err != nil {
					return err
				}
			}
		default:
			return invalid(path, "JSON 格式错误")
		}
		_, err = d.Token()
		return err
	}
	if err := walk(0, "message"); err != nil {
		return err
	}
	if _, err := d.Token(); err != io.EOF {
		return invalid("message", "JSON 尾部内容无效")
	}
	return nil
}

func checkSurrogates(raw []byte) error {
	for i := 0; i < len(raw); i++ {
		if raw[i] != '\\' {
			continue
		}
		i++
		if i >= len(raw) || raw[i] != 'u' {
			continue
		}
		if i+4 >= len(raw) {
			return invalid("message", "Unicode 转义无效")
		}
		n, err := strconv.ParseUint(string(raw[i+1:i+5]), 16, 16)
		if err != nil {
			return invalid("message", "Unicode 转义无效")
		}
		i += 4
		if n >= 0xdc00 && n <= 0xdfff {
			return invalid("message", "孤立 Unicode 代理项")
		}
		if n < 0xd800 || n > 0xdbff {
			continue
		}
		if i+6 >= len(raw) || raw[i+1] != '\\' || raw[i+2] != 'u' {
			return invalid("message", "孤立 Unicode 代理项")
		}
		low, err := strconv.ParseUint(string(raw[i+3:i+7]), 16, 16)
		if err != nil || low < 0xdc00 || low > 0xdfff {
			return invalid("message", "孤立 Unicode 代理项")
		}
		i += 6
	}
	return nil
}
