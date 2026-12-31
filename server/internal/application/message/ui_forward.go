package message

import (
	fileapp "app/internal/application/file"
	"app/internal/uimessage"
	"context"
	"encoding/json"
)

func (s *Service) prepareUIForwardResources(ctx context.Context, raw json.RawMessage, depth int) (json.RawMessage, error) {
	if depth > maxForwardBundleDepth {
		return nil, ErrForwardUnsupportedMessage
	}
	var header forwardBodyEnvelope
	if err := json.Unmarshal(raw, &header); err != nil {
		return nil, err
	}
	if header.Type == "ui" {
		body, err := uimessage.ParseStored(raw)
		if err != nil {
			return nil, err
		}
		err = body.Walk(func(b *uimessage.Block) error {
			if b.IconFileID == "" || s.files == nil {
				return nil
			}
			if err := s.files.ValidateTemporaryFiles(ctx, []string{b.IconFileID}); err != nil {
				if code := fileapp.ErrorCodeOf(err); code == fileapp.CodeNotFound || code == fileapp.CodeInvalidRequest {
					b.IconFileID = ""
					return nil
				}
				return err
			}
			return nil
		})
		if err != nil {
			return nil, err
		}
		return body.MarshalStored()
	}
	if header.Type == messageTypeForwardBundle {
		var bundle forwardBundleMessageBody
		if err := json.Unmarshal(raw, &bundle); err != nil {
			return nil, err
		}
		for i := range bundle.Items {
			body, err := s.prepareUIForwardResources(ctx, bundle.Items[i].Body, depth+1)
			if err != nil {
				return nil, err
			}
			bundle.Items[i].Body = body
		}
		return json.Marshal(bundle)
	}
	return raw, nil
}
