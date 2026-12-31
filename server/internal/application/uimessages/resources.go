package uimessages

import (
	"bytes"
	"context"
	"errors"
	"time"

	fileapp "app/internal/application/file"
	"app/internal/uimessage"
)

func (s *Service) PrepareResources(ctx context.Context, appID string, body uimessage.Body) (uimessage.Body, error) {
	// Clone before replacing URLs: retries fingerprint and prepare the original request.
	raw, _ := body.MarshalSendCopy()
	body, err := uimessage.ParseSend(raw)
	if err != nil {
		return body, newError("invalid_request", err.Error())
	}
	release, err := s.AcquireIngestion(ctx, appID, body)
	if err != nil {
		return body, err
	}
	defer release()
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	// All prohibited source addresses fail the whole message, even optional
	// icons. Transient icon resolution failures use the normal text-only fallback.
	err = body.WalkPaths(func(b *uimessage.Block, path string) error {
		sources := []struct {
			url, field string
			icon       bool
		}{}
		if b.Type == "image" {
			sources = append(sources, struct {
				url, field string
				icon       bool
			}{b.URL, "url", false})
		}
		if b.Icon != "" {
			sources = append(sources, struct {
				url, field string
				icon       bool
			}{b.Icon, "icon", true})
		}
		for _, source := range sources {
			if err := s.resources.ValidateSource(ctx, source.url); err != nil {
				var failure Error
				if source.icon && errors.As(err, &failure) && !failure.RejectMessage {
					b.Icon = ""
					continue
				}
				return fieldFailure(path+"."+source.field, err)
			}
		}
		return nil
	})
	if err != nil {
		return body, err
	}

	err = body.WalkPaths(func(b *uimessage.Block, path string) error {
		if b.Type == "image" {
			file, w, h, err := s.ingestResource(ctx, b.URL, false)
			if err != nil {
				return fieldFailure(path+".url", err)
			}
			b.URL = ""
			b.FileID = file.ID
			b.Width = w
			b.Height = h
		}
		if b.Icon != "" {
			file, _, _, err := s.ingestResource(ctx, b.Icon, true)
			b.Icon = ""
			if err != nil {
				var failure Error
				// Prohibited addresses, limits and resource admission are deterministic
				// failures, even for an optional icon. Other icon failures degrade to text.
				if errors.As(err, &failure) && (failure.Code == "request_too_large" || failure.Code == "rate_limited" || failure.RejectMessage) {
					return fieldFailure(path+".icon", err)
				}
			} else {
				b.IconFileID = file.ID
			}
		}
		return nil
	})
	return body, err
}
func (s *Service) ingestResource(ctx context.Context, source string, icon bool) (fileapp.TemporaryFile, int, int, error) {
	encoded, w, h, err := s.resources.Bitmap(ctx, source, icon)
	if err != nil {
		return fileapp.TemporaryFile{}, 0, 0, err
	}
	if err := ctx.Err(); err != nil {
		return fileapp.TemporaryFile{}, 0, 0, newError("internal_error", "资源接入超时")
	}
	file, err := s.files.UploadTemporary(ctx, fileapp.UploadTemporaryCommand{Content: bytes.NewReader(encoded), SizeBytes: int64(len(encoded)), ContentType: "image/webp", UIProtected: true})
	if err != nil {
		return fileapp.TemporaryFile{}, 0, 0, newError("internal_error", "资源暂时无法保存")
	}
	return file, w, h, nil
}
