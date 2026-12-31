package documentmigration

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"unicode"
)

// ReadExternalAssets accepts explicitly supplied, offline resource bytes. Source
// URLs are lookup keys only; no network request or signed-URL refresh is made.
func ReadExternalAssets(r io.Reader) (map[string]Asset, error) {
	return readExternalAssets(r, "", "")
}
func ReadExternalAssetFiles(r io.Reader, manifestRoot, outputRoot string) (map[string]Asset, error) {
	return readExternalAssets(r, manifestRoot, outputRoot)
}
func readExternalAssets(r io.Reader, manifestRoot, outputRoot string) (map[string]Asset, error) {
	decoder := json.NewDecoder(io.LimitReader(r, (1<<30)+1))
	decoder.DisallowUnknownFields()
	var assets map[string]Asset
	if err := decoder.Decode(&assets); err != nil {
		return nil, errors.New("invalid external resource manifest")
	}
	var extra any
	if err := decoder.Decode(&extra); err != io.EOF {
		return nil, errors.New("trailing external resource manifest data")
	}
	if len(assets) > 10000 {
		return nil, errors.New("too many external resources")
	}
	var total int64
	for key, asset := range assets {
		parsed, err := url.Parse(key)
		if err != nil || !safeExternalAssetKey(key, parsed) {
			return nil, errors.New("invalid external resource URL key")
		}
		typ, _, err := mime.ParseMediaType(asset.MIME)
		if err != nil || typ != asset.MIME {
			return nil, errors.New("external resource metadata mismatch")
		}
		var size int64
		if asset.File != nil {
			if manifestRoot == "" || outputRoot == "" || len(asset.Data) > 0 {
				return nil, errors.New("file resource requires manifest directory")
			}
			input, err := resolveAssetFile(manifestRoot, asset.File.Path)
			if err != nil {
				return nil, err
			}
			stream, err := os.Open(input)
			if err != nil {
				return nil, err
			}
			ref, _, err := StoreBinary(outputRoot, stream, 500<<20)
			stream.Close()
			if err != nil {
				return nil, err
			}
			if ref.SHA != asset.SHA || ref.SHA != asset.File.SHA || ref.Size != asset.File.Size {
				return nil, errors.New("external resource checksum or size mismatch")
			}
			asset.File = &ref
			size = ref.Size
		} else {
			if sum(asset.Data) != asset.SHA {
				return nil, errors.New("external resource metadata or checksum mismatch")
			}
			size = int64(len(asset.Data))
			if outputRoot != "" {
				ref, _, err := StoreBinary(outputRoot, bytes.NewReader(asset.Data), 500<<20)
				if err != nil {
					return nil, err
				}
				asset.Data = nil
				asset.File = &ref
			}
		}
		assets[key] = asset
		total += size
		if total > 500<<20 {
			return nil, errors.New("external resources exceed 500 MiB")
		}
	}
	return assets, nil
}

func safeExternalAssetKey(key string, parsed *url.URL) bool {
	if key == "" || strings.Contains(key, "\\") || strings.IndexFunc(key, unicode.IsControl) >= 0 || parsed.User != nil || parsed.Opaque != "" {
		return false
	}
	if parsed.Scheme != "" {
		return (parsed.Scheme == "https" || parsed.Scheme == "http") && parsed.Hostname() != ""
	}
	// Relative paths are exact lookup keys, never filesystem or network reads.
	return parsed.Host == "" && !strings.HasPrefix(key, "//") && parsed.Path != "" && !strings.Contains(parsed.Path, "\\") && strings.IndexFunc(parsed.Path, unicode.IsControl) < 0
}

func resolveAssetFile(root, key string) (string, error) {
	if key == "" || filepath.IsAbs(key) || strings.Contains(key, "\\") {
		return "", errors.New("invalid resource file path")
	}
	base, err := filepath.EvalSymlinks(root)
	if err != nil {
		return "", err
	}
	full, err := filepath.EvalSymlinks(filepath.Join(base, filepath.FromSlash(key)))
	if err != nil {
		return "", err
	}
	relative, err := filepath.Rel(base, full)
	if err != nil || relative == ".." || strings.HasPrefix(relative, ".."+string(os.PathSeparator)) {
		return "", errors.New("resource file outside manifest directory")
	}
	info, err := os.Stat(full)
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", errors.New("resource is not a regular file")
	}
	return full, nil
}
