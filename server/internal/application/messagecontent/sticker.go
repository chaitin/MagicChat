package messagecontent

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	messageapp "app/internal/application/message"
	"app/internal/application/sticker"
)

type stickerBody struct {
	Type      string `json:"type"`
	StickerID string `json:"sticker_id"`
}

// 仅在 Prepare 和 Finalize 之间带上服务端查到的名称，不写入消息正文。
type preparedSticker struct {
	stickerBody
	Name string `json:"name"`
}

func (s *Service) prepareSticker(ctx context.Context, raw json.RawMessage) (json.RawMessage, error) {
	var body stickerBody
	if json.Unmarshal(raw, &body) != nil {
		return nil, messageapp.InvalidRequestError(messageBodyMalformed, nil)
	}
	if s.stickerName == nil {
		return nil, messageapp.InternalError(errors.New("sticker resolver is required"))
	}
	name, err := s.stickerName(ctx, body.StickerID)
	switch {
	case errors.Is(err, sticker.ErrInvalidID):
		return nil, messageapp.InvalidRequestError(err.Error(), err)
	case errors.Is(err, sticker.ErrNotFound):
		return nil, messageapp.NotFoundError(err.Error(), err)
	case err != nil:
		return nil, messageapp.InternalError(err)
	}
	body.Type = TypeSticker
	return json.Marshal(preparedSticker{body, name})
}

func finalizeSticker(raw json.RawMessage) (json.RawMessage, string, error) {
	var prepared preparedSticker
	if err := json.Unmarshal(raw, &prepared); err != nil {
		return nil, "", err
	}
	if err := sticker.ValidateID(prepared.StickerID); err != nil {
		return nil, "", err
	}
	body, err := json.Marshal(prepared.stickerBody)
	return body, strings.TrimSpace("[表情] " + prepared.Name), err
}
