package documentmigration

import (
	"encoding/base64"
	"encoding/json"
	"errors"
)

// Keep the complete encoded package below Node/V8's single-string limit.
// Includes Base64, document snapshots, evidence and JSON syntax, not just assets.
const MaxSourceJSONBytes = 256 << 20

var ErrSourceJSONTooLarge = errors.New("source JSON exceeds 256 MiB encoded limit; reduce the migration scope (for example with --project)")

func MarshalSource(source Source) ([]byte, error) {
	return marshalSourceLimit(source, MaxSourceJSONBytes)
}

func marshalSourceLimit(source Source, limit int) ([]byte, error) {
	// Reject oversized payloads before json.Marshal allocates their Base64 text.
	var payload int64
	for _, asset := range source.Assets {
		payload += int64(base64.StdEncoding.EncodedLen(len(asset.Data)))
	}
	for _, doc := range source.Documents {
		payload += int64(len(doc.State)) + int64(base64.StdEncoding.EncodedLen(len(doc.File)))
		if doc.Markdown != nil {
			payload += int64(len(*doc.Markdown))
		}
	}
	if payload > int64(limit) {
		return nil, ErrSourceJSONTooLarge
	}
	data, err := json.Marshal(source)
	if err != nil {
		return nil, err
	}
	if len(data) > limit {
		return nil, ErrSourceJSONTooLarge
	}
	return data, nil
}
