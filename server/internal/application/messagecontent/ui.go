package messagecontent

import (
	"app/internal/uimessage"
	"context"
	"encoding/json"
)

type uiHandler struct{}

func (uiHandler) Type() string                       { return TypeUI }
func (uiHandler) Validate(raw json.RawMessage) error { _, err := uimessage.ParseSend(raw); return err }
func (uiHandler) Normalize(_ context.Context, raw json.RawMessage) (json.RawMessage, error) {
	body, err := uimessage.ParseSend(raw)
	if err != nil {
		return nil, err
	}
	return json.Marshal(body)
}
func (uiHandler) Summary(raw json.RawMessage) (string, error) {
	body, err := uimessage.ParseStored(raw)
	if err != nil {
		return "", err
	}
	return body.Summary()
}
