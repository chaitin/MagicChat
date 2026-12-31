package message

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"gorm.io/gorm"
)

type finishSendBody func() (json.RawMessage, string, error)

type sendBody struct {
	raw      json.RawMessage
	finalize FinalizeBody
	summary  string // pre-finalized sends require no external work
}

type linkSendKey struct{ senderType, senderID, conversationID, clientMessageID string }

// A send calls finish only after authorization, deduplication and any quota
// checks. For links, roll back at that boundary: a first send may already have
// provisionally opened an app conversation or reserved quota. Neither those
// changes nor their locks may survive while the remote site supplies its title.
func (s *Service) runSendTransaction(ctx context.Context, key linkSendKey, body sendBody, send func(*gorm.DB, finishSendBody) error) error {
	db := s.db.WithContext(ctx)
	if body.finalize == nil {
		return db.Transaction(func(tx *gorm.DB) error {
			return send(tx, func() (json.RawMessage, string, error) { return body.raw, body.summary, nil })
		})
	}
	finish := func() (json.RawMessage, string, error) { return body.finalize(ctx, body.raw) }
	var header struct{ Type string }
	if json.Unmarshal(body.raw, &header) != nil || (strings.TrimSpace(header.Type) != "link" && strings.TrimSpace(header.Type) != "ui") {
		return db.Transaction(func(tx *gorm.DB) error { return send(tx, finish) })
	}
	// Serialize only identical send keys, outside all transactions. Wait through
	// commit, not just the fetch: each waiter then rechecks its own permissions
	// and uses the normal database idempotency path, not another user's result.
	done := make(chan struct{})
	for {
		other, loaded := s.linkSends.LoadOrStore(key, done)
		if !loaded {
			break
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-other.(chan struct{}):
		}
	}
	defer func() { s.linkSends.Delete(key); close(done) }()

	previewNeeded := errors.New("link preview required")
	err := db.Transaction(func(tx *gorm.DB) error {
		return send(tx, func() (json.RawMessage, string, error) { return nil, "", previewNeeded })
	})
	if err != previewNeeded {
		return err // Includes an already committed duplicate: no remote request.
	}
	resolved, summary, err := finish()
	if err != nil {
		return err
	}
	// Recheck the same rules under lock; membership, quota or the idempotency
	// key may have changed while we were outside the transaction.
	return db.Transaction(func(tx *gorm.DB) error {
		return send(tx, func() (json.RawMessage, string, error) { return resolved, summary, nil })
	})
}
