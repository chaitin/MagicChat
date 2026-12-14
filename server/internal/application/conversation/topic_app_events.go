package conversation

import (
	"encoding/json"
	"time"

	appapp "app/internal/application/app"
	"app/internal/application/conversationaccess"
	"app/internal/store"

	"gorm.io/gorm"
)

const appEventTopicClosed = "topic.closed"

type topicClosedAppEventPayload struct {
	Archived             bool   `json:"archived"`
	ConversationID       string `json:"conversation_id"`
	ParentConversationID string `json:"parent_conversation_id"`
	SourceMessageID      string `json:"source_message_id"`
}

// Lock application rows before the parent, as in app deletion. Re-read the
// active participants after waiting; never deliver to a departed participant.
func loadTopicForArchive(db *gorm.DB, topicID string) (conversationaccess.Context, []store.App, error) {
	var candidates []string
	err := db.Model(&store.ConversationTopicParticipant{}).
		Where("conversation_id = ? AND participant_type = ?", topicID, store.ConversationMemberTypeApp).
		Pluck("participant_id", &candidates).Error
	if err != nil {
		return conversationaccess.Context{}, nil, err
	}
	var direct []string
	err = db.Model(&store.AppConversation{}).Joins("JOIN conversation_topics ct ON ct.parent_conversation_id=app_conversations.conversation_id").Where("ct.conversation_id=?", topicID).Pluck("app_conversations.app_id", &direct).Error
	if err != nil {
		return conversationaccess.Context{}, nil, err
	}
	apps, err := appapp.LockOutboxApps(db, append(candidates, direct...))
	if err != nil {
		return conversationaccess.Context{}, nil, err
	}
	access, err := conversationaccess.Load(db, topicID, true)
	if err != nil || !access.IsTopic() || access.IsArchived() {
		return access, nil, err
	}
	active, err := conversationaccess.ActiveTopicParticipantIDs(db, access, store.ConversationMemberTypeApp)
	if err != nil {
		return access, nil, err
	}
	eligible := make(map[string]bool, len(candidates))
	for _, id := range candidates {
		eligible[id] = false
	}
	for _, id := range active {
		if _, known := eligible[id]; !known {
			return access, nil, ErrTopicChanged
		}
		eligible[id] = true
	}
	recipients := apps[:0]
	for _, app := range apps {
		if eligible[app.ID] {
			recipients = append(recipients, app)
		}
	}
	return access, recipients, nil
}

func createTopicClosedAppEventOutbox(db *gorm.DB, access conversationaccess.Context, apps []store.App, now time.Time) ([]AppEvent, error) {
	if len(apps) == 0 {
		return nil, nil
	}
	payload, err := json.Marshal(topicClosedAppEventPayload{
		Archived: true, ConversationID: access.Conversation.ID,
		ParentConversationID: access.Topic.ParentConversationID,
		SourceMessageID:      access.Topic.SourceMessageID,
	})
	if err != nil {
		return nil, err
	}
	events := make([]AppEvent, 0, len(apps))
	for _, app := range apps {
		stored := store.AppEventOutbox{
			AppID: app.ID, Event: appEventTopicClosed, Payload: payload, CreatedAt: now,
		}
		if err := db.Create(&stored).Error; err != nil {
			return nil, err
		}
		events = append(events, AppEvent{
			AppID: stored.AppID, Cursor: stored.ID, Event: stored.Event, Payload: stored.Payload,
		})
	}
	return events, nil
}
