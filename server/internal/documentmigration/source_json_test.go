package documentmigration

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"testing"
)

func TestMarshalSourceEncodedLimit(t *testing.T) {
	s := Source{Version: 1, Assets: map[string]Asset{"first": {Data: bytes.Repeat([]byte{1}, 100)}, "second": {Data: bytes.Repeat([]byte{2}, 100)}}, Evidence: map[string]string{"value": string(bytes.Repeat([]byte{0}, 100))}}
	expected, err := json.Marshal(s)
	if err != nil {
		t.Fatal(err)
	}
	actual, err := marshalSourceLimit(s, len(expected))
	if err != nil || !bytes.Equal(expected, actual) {
		t.Fatal("exact limit rejected", err)
	}
	if _, err := marshalSourceLimit(s, len(expected)-1); !errors.Is(err, ErrSourceJSONTooLarge) {
		t.Fatal("metadata/encoding budget not checked", err)
	}
	if _, err := marshalSourceLimit(s, 100); !errors.Is(err, ErrSourceJSONTooLarge) {
		t.Fatal("aggregate payload accepted", err)
	}
}

type forbiddenResourceReader struct{ called bool }

func (r *forbiddenResourceReader) GetTemporary(context.Context, string) (io.ReadCloser, error) {
	r.called = true
	return nil, errors.New("must reject before reading 400 MiB")
}
func TestHydrateRejectsEncodedOversizeBeforeReading(t *testing.T) {
	db := database(t)
	db.Exec("CREATE TABLE temporary_files(id text,object_key text,size_bytes integer,created_at datetime,expires_at datetime)")
	id := "10000000-0000-4000-8000-000000000099"
	db.Exec("INSERT INTO temporary_files(id,object_key,size_bytes)VALUES(?,?,?)", id, "temporary/file", 400<<20)
	reader := &forbiddenResourceReader{}
	s := Source{}
	if err := HydrateResources(context.Background(), db, reader, &s, []string{id}); !errors.Is(err, ErrSourceJSONTooLarge) {
		t.Fatal("large encoded resource not rejected", err)
	}
	if reader.called {
		t.Fatal("large source resource read before budget check")
	}
}
