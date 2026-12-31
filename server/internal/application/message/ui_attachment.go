package message

import (
	"context"
)

func (s *Service) AuthorizeUIAttachmentRead(ctx context.Context, userID, conversationID string, seq int64) (bool, error) {
	access, err := loadUserConversationAccess(s.db.WithContext(ctx), conversationID, userID, false)
	if err != nil {
		return false, mapChoiceResponseError(err)
	}
	if seq < access.visibleFromSeq() {
		return false, forbidden("附件不可见", nil)
	}
	return true, nil
}

// File reads consume a boolean policy result; authorization failures are not
// infrastructure failures and never reach the URL signing operation.
func (s *Service) CanReadMessageAttachment(ctx context.Context, userID, conversationID string, seq int64) (bool, error) {
	allowed, err := s.AuthorizeUIAttachmentRead(ctx, userID, conversationID, seq)
	if ErrorCodeOf(err) == CodeForbidden || ErrorCodeOf(err) == CodeNotFound {
		return false, nil
	}
	return allowed, err
}
func (s *Service) CanReadAppMessageAttachment(ctx context.Context, appID, conversationID string, seq int64) (bool, error) {
	access, err := s.AuthorizeAppConversation(ctx, AppConversationAccessCommand{AppID: appID, ConversationID: conversationID})
	if err != nil {
		if ErrorCodeOf(err) == CodeForbidden || ErrorCodeOf(err) == CodeNotFound {
			return false, nil
		}
		return false, err
	}
	return seq >= access.HistoryVisibleFromSeq, nil
}
