package message

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"app/internal/store"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

const topicSourceVirtualType = "topic_source"

func (s *Service) List(ctx context.Context, cmd ListCommand) (ListResult, error) {
	if cmd.BeforeSeq != nil && cmd.AfterSeq != nil {
		return ListResult{}, InvalidRequestError("before_seq 和 after_seq 不能同时传", nil)
	}
	limit := cmd.Limit
	if limit <= 0 {
		limit = DefaultHistoryLimit
	}
	if limit > MaxHistoryLimit {
		limit = MaxHistoryLimit
	}
	db := s.db.WithContext(ctx)
	member, err := requireReadableConversationMember(db, cmd.AccountID, cmd.ConversationID)
	if err != nil {
		return ListResult{}, mapHistoryAccessError(err)
	}
	visibleFromSeq := member.HistoryVisibleFromSeq
	if visibleFromSeq < 1 {
		visibleFromSeq = 1
	}
	needsReverse := false
	pageQuery := storedMessagePageQuery{
		ConversationID: cmd.ConversationID, VisibleFromSeq: visibleFromSeq, Limit: limit,
	}
	if cmd.BeforeSeq != nil {
		pageQuery.BeforeSeq = cmd.BeforeSeq
		pageQuery.Descending = true
		needsReverse = true
	} else if cmd.AfterSeq != nil {
		pageQuery.AfterSeq = cmd.AfterSeq
	} else {
		pageQuery.Descending = true
		needsReverse = true
	}
	stored, err := s.loadStoredMessagePage(ctx, db, pageQuery)
	if err != nil {
		return ListResult{}, internalError(err)
	}
	if needsReverse {
		reverseStoredMessages(stored)
	}
	hasMoreBefore, hasMoreAfter, err := visibleMessagePageBounds(db, cmd.ConversationID, visibleFromSeq, stored)
	if err != nil {
		return ListResult{}, internalError(err)
	}
	messages, err := newMessagesForUser(db, stored, visibleFromSeq, cmd.AccountID)
	if err != nil {
		return ListResult{}, internalError(err)
	}
	if err := attachMessageTopics(db, messages); err != nil {
		return ListResult{}, internalError(err)
	}
	if err := attachMessageReactions(db, messages, cmd.AccountID); err != nil {
		return ListResult{}, internalError(err)
	}
	if err := attachMessageChoices(db, messages, cmd.AccountID); err != nil {
		return ListResult{}, internalError(err)
	}
	if cmd.AfterSeq == nil && !hasMoreBefore {
		messages, err = prependTopicSourceMessage(db, cmd.ConversationID, messages)
		if err != nil {
			return ListResult{}, internalError(err)
		}
	}
	page := Page{HasMoreAfter: hasMoreAfter, HasMoreBefore: hasMoreBefore, Limit: limit}
	if len(stored) > 0 {
		page.OldestSeq = stored[0].Seq
		page.NewestSeq = stored[len(stored)-1].Seq
	}
	return ListResult{Messages: messages, Page: page}, nil
}

func prependTopicSourceMessage(db *gorm.DB, conversationID string, messages []Message) ([]Message, error) {
	var topic store.ConversationTopic
	result := db.Where("conversation_id = ?", conversationID).Limit(1).Find(&topic)
	if result.Error != nil {
		return nil, result.Error
	}
	if result.RowsAffected == 0 {
		return messages, nil
	}

	root := Message{
		Body:           topic.SourceMessageBody,
		Choice:         emptyChoiceState(topic.SourceMessageBody),
		ConversationID: conversationID,
		CreatedAt:      topic.CreatedAt,
		ID:             uuid.NewSHA1(uuid.NameSpaceOID, []byte(topicSourceVirtualType+":"+conversationID)).String(),
		Reactions:      []ReactionSummary{},
		Sender: Identity{
			ID:   dereferenceMessageString(topic.SourceSenderID),
			Name: topic.SourceSenderName,
			Type: topic.SourceSenderType,
		},
		Seq:         0,
		Summary:     topic.SourceMessageSummary,
		VirtualType: topicSourceVirtualType,
	}
	return append([]Message{root}, messages...), nil
}

func dereferenceMessageString(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func attachMessageTopics(db *gorm.DB, messages []Message) error {
	if len(messages) == 0 {
		return nil
	}
	messageIDs := make([]string, 0, len(messages))
	for _, message := range messages {
		messageIDs = append(messageIDs, message.ID)
	}
	var topics []store.ConversationTopic
	if err := db.Select("conversation_id", "source_message_id", "archived_at").Where("source_message_id IN ?", messageIDs).Find(&topics).Error; err != nil {
		return err
	}
	byMessageID := make(map[string]store.ConversationTopic, len(topics))
	for _, topic := range topics {
		byMessageID[topic.SourceMessageID] = topic
	}
	topicIDs := make([]string, 0, len(topics))
	for _, topic := range topics {
		topicIDs = append(topicIDs, topic.ConversationID)
	}
	previews, err := batchTopicPreviews(db, topicIDs)
	if err != nil {
		return err
	}
	for index := range messages {
		if topic, ok := byMessageID[messages[index].ID]; ok {
			recentReplies := previews[topic.ConversationID]
			messages[index].Topic = &MessageTopic{
				Archived: topic.ArchivedAt != nil, ConversationID: topic.ConversationID,
				RecentReplies: recentReplies,
			}
		}
	}
	return nil
}

type recentTopicReplyRecord struct {
	ConversationID string
	CreatedAt      time.Time
	ID             string
	SenderID       *string
	SenderType     string
	Summary        string
}

func batchTopicPreviews(db *gorm.DB, ids []string) (map[string][]MessageTopicReply, error) {
	result := make(map[string][]MessageTopicReply, len(ids))
	if len(ids) == 0 {
		return result, nil
	}
	model := any(&store.Message{})
	if store.MessagePartitioningEnabled(db) {
		model = &store.MessageRegistry{}
	}
	var records []recentTopicReplyRecord
	// Limit each topic before merging, rather than ranking its entire history.
	for start := 0; start < len(ids); start += 64 {
		var queries []string
		var args []any
		for _, id := range ids[start:min(start+64, len(ids))] {
			q := applyOnlineStoredMessageWindow(db.Model(model)).Select("conversation_id,created_at,id,sender_id,sender_type,summary,seq").
				Where("conversation_id = ? AND deleted_at IS NULL AND revoked_at IS NULL", id).
				Where("sender_type IN ?", []string{store.MessageSenderTypeUser, store.MessageSenderTypeApp}).Order("seq DESC").Limit(3)
			queries = append(queries, "SELECT * FROM (?) AS part")
			args = append(args, q)
		}
		var batch []recentTopicReplyRecord
		if err := db.Raw(strings.Join(queries, " UNION ALL ")+" ORDER BY seq ASC", args...).Scan(&batch).Error; err != nil {
			return nil, err
		}
		records = append(records, batch...)
	}
	for _, record := range records {
		senderID := ""
		if record.SenderID != nil {
			senderID = *record.SenderID
		}
		result[record.ConversationID] = append(result[record.ConversationID], MessageTopicReply{
			CreatedAt: record.CreatedAt, ID: record.ID,
			Sender: Identity{ID: senderID, Type: record.SenderType}, Summary: record.Summary,
		})
	}
	return result, nil
}

func newMessagesForUser(db *gorm.DB, values []store.Message, visibleFromSeq int64, userID string) ([]Message, error) {
	return messagesForScopes(db, values, func(string) int64 { return max(1, visibleFromSeq) }, userID)
}

func messagesForScopes(db *gorm.DB, values []store.Message, visibleFrom func(string) int64, userID string) ([]Message, error) {
	result := make([]Message, len(values))
	replyIDs := make([]string, 0, len(values))
	for index, value := range values {
		result[index] = newMessage(value)
		result[index].EditableBody = editableRevokedMessageBody(value, userID)
		if value.RevokedAt == nil && value.ReplyToMessageID != nil {
			replyIDs = append(replyIDs, *value.ReplyToMessageID)
		}
	}
	if len(replyIDs) == 0 || len(values) == 0 {
		return result, nil
	}
	allowed := make(map[string]string, len(replyIDs))
	for _, v := range values {
		if v.ReplyToMessageID != nil {
			allowed[*v.ReplyToMessageID] = v.ConversationID
		}
	}
	quotedByID := make(map[string]store.Message, len(replyIDs))
	if store.MessagePartitioningEnabled(db) {
		var registries []store.MessageRegistry
		if err := applyOnlineStoredMessageWindow(db).Where(
			"id IN ? AND deleted_at IS NULL", replyIDs,
		).Find(&registries).Error; err != nil {
			return nil, err
		}
		for _, registry := range registries {
			if allowed[registry.ID] != registry.ConversationID || registry.Seq < visibleFrom(registry.ConversationID) {
				continue
			}
			quotedByID[registry.ID] = store.Message{
				ID: registry.ID, ConversationID: registry.ConversationID, Seq: registry.Seq,
				SenderType: registry.SenderType, SenderID: registry.SenderID,
				Summary: registry.Summary, RevokedAt: registry.RevokedAt,
			}
		}
	} else {
		var quoted []store.Message
		if err := applyOnlineStoredMessageWindow(db).Where(
			"id IN ? AND deleted_at IS NULL", replyIDs,
		).Find(&quoted).Error; err != nil {
			return nil, err
		}
		for _, message := range quoted {
			if allowed[message.ID] != message.ConversationID || message.Seq < visibleFrom(message.ConversationID) {
				continue
			}
			quotedByID[message.ID] = message
		}
	}

	userIDs := make([]string, 0)
	appIDs := make([]string, 0)
	for _, quoted := range quotedByID {
		if quoted.SenderID == nil {
			continue
		}
		switch quoted.SenderType {
		case store.MessageSenderTypeUser:
			userIDs = append(userIDs, *quoted.SenderID)
		case store.MessageSenderTypeApp:
			appIDs = append(appIDs, *quoted.SenderID)
		}
	}
	senderNames := make(map[string]string, len(userIDs)+len(appIDs))
	if len(userIDs) > 0 {
		var users []store.User
		if err := db.Select("id", "name").Find(&users, "id IN ?", userIDs).Error; err != nil {
			return nil, err
		}
		for _, user := range users {
			senderNames[store.MessageSenderTypeUser+"/"+user.ID] = user.Name
		}
		for _, quoted := range quotedByID {
			if quoted.SenderType != store.MessageSenderTypeUser {
				continue
			}
			senderID := ""
			if quoted.SenderID != nil {
				senderID = *quoted.SenderID
			}
			if _, ok := senderNames[store.MessageSenderTypeUser+"/"+senderID]; !ok {
				return nil, gorm.ErrRecordNotFound
			}
		}
	}
	if len(appIDs) > 0 {
		var apps []store.App
		if err := db.Unscoped().Select("id", "name").Find(&apps, "id IN ?", appIDs).Error; err != nil {
			return nil, err
		}
		for _, app := range apps {
			name := app.Name
			if name == "" {
				name = "应用"
			}
			senderNames[store.MessageSenderTypeApp+"/"+app.ID] = name
		}
	}

	for index, value := range values {
		if value.RevokedAt != nil || value.ReplyToMessageID == nil {
			continue
		}
		quoted, ok := quotedByID[*value.ReplyToMessageID]
		if !ok || quoted.ConversationID != value.ConversationID {
			continue
		}
		senderID := ""
		senderName := ""
		if quoted.SenderID != nil {
			senderID = *quoted.SenderID
			senderName = senderNames[quoted.SenderType+"/"+senderID]
		}
		switch quoted.SenderType {
		case store.MessageSenderTypeApp:
			if senderName == "" {
				senderName = "应用"
			}
		case store.MessageSenderTypeSystem:
			senderName = "系统"
		}
		summary := quoted.Summary
		if quoted.RevokedAt != nil {
			summary = "该消息已被撤回"
		}
		result[index].ReplyTo = &Reply{
			ID: quoted.ID, Sender: Identity{ID: senderID, Name: senderName, Type: quoted.SenderType},
			Seq: quoted.Seq, Summary: summary,
		}
	}
	return result, nil
}

func requireReadableConversationMember(db *gorm.DB, userID, conversationID string) (store.ConversationMember, error) {
	access, err := loadUserConversationAccess(db, conversationID, userID, false)
	if err != nil {
		return store.ConversationMember{}, err
	}
	member := access.Member
	member.HistoryVisibleFromSeq = access.visibleFromSeq()
	return member, nil
}

func visibleMessagePageBounds(db *gorm.DB, conversationID string, visibleFromSeq int64, messages []store.Message) (bool, bool, error) {
	if len(messages) == 0 {
		return false, false, nil
	}
	oldestSeq := messages[0].Seq
	newestSeq := messages[len(messages)-1].Seq
	hasMoreBefore, err := visibleMessageExists(db, conversationID, visibleFromSeq, "seq < ?", oldestSeq)
	if err != nil {
		return false, false, err
	}
	hasMoreAfter, err := visibleMessageExists(db, conversationID, visibleFromSeq, "seq > ?", newestSeq)
	if err != nil {
		return false, false, err
	}
	return hasMoreBefore, hasMoreAfter, nil
}

func visibleMessageExists(db *gorm.DB, conversationID string, visibleFromSeq int64, condition string, args ...any) (bool, error) {
	model := any(&store.Message{})
	if store.MessagePartitioningEnabled(db) {
		model = &store.MessageRegistry{}
	}
	var value struct{ ID string }
	result := db.Model(model).Select("id").
		Scopes(applyOnlineStoredMessageWindow).
		Where("conversation_id = ? AND deleted_at IS NULL AND seq >= ?", conversationID, visibleFromSeq).
		Where(condition, args...).Limit(1).Find(&value)
	if result.Error != nil {
		return false, result.Error
	}
	return result.RowsAffected > 0, nil
}

func reverseStoredMessages(messages []store.Message) {
	for left, right := 0, len(messages)-1; left < right; left, right = left+1, right-1 {
		messages[left], messages[right] = messages[right], messages[left]
	}
}

// 表情正文只有 ID，客户端不能像普通消息一样从正文生成摘要。撤回后不下发表情名称。
func (m Message) StickerSummary() string {
	if m.RevokedAt != nil || !strings.HasPrefix(m.Summary, "[表情]") {
		return ""
	}
	var header struct{ Type string }
	if json.Unmarshal(m.Body, &header) != nil || header.Type != "sticker" {
		return ""
	}
	return m.Summary
}

func newMessage(value store.Message) Message {
	senderID := ""
	if value.SenderID != nil {
		senderID = *value.SenderID
	}
	clientMessageID := ""
	if value.ClientMessageID != nil {
		clientMessageID = *value.ClientMessageID
	}
	replyToMessageID := ""
	if value.ReplyToMessageID != nil {
		replyToMessageID = *value.ReplyToMessageID
	}
	revokedByUserID := ""
	if value.RevokedByUserID != nil {
		revokedByUserID = *value.RevokedByUserID
	}
	var delegatedBy *Identity
	if value.DelegatedByType != nil && value.DelegatedByID != nil {
		delegatedBy = &Identity{ID: *value.DelegatedByID, Name: value.DelegatedByName, Type: *value.DelegatedByType}
	}
	result := Message{
		ContentVersion:  max(1, value.ContentVersion),
		ClientMessageID: clientMessageID, ConversationID: value.ConversationID,
		CreatedAt: value.CreatedAt, DelegatedBy: delegatedBy, ID: value.ID,
		ReplyToMessageID: replyToMessageID, RevokedAt: value.RevokedAt,
		RevokedByUserID: revokedByUserID, Sender: Identity{ID: senderID, Type: value.SenderType},
		Seq: value.Seq,
	}
	if value.RevokedAt == nil {
		result.Summary = value.Summary
		result.Body = value.Body
		result.Choice = emptyChoiceState(value.Body)
	}
	return result
}

func newMessageForUser(db *gorm.DB, value store.Message, userID string) (Message, error) {
	result := newMessage(value)
	result.EditableBody = editableRevokedMessageBody(value, userID)
	if value.RevokedAt != nil || value.ReplyToMessageID == nil {
		return result, nil
	}
	quoted, ok, err := findVisibleReplyToMessageForUser(db, value.ConversationID, *value.ReplyToMessageID, userID)
	if err != nil || !ok {
		return result, err
	}
	senderID := ""
	if quoted.SenderID != nil {
		senderID = *quoted.SenderID
	}
	senderName, err := messageSenderName(db, quoted.SenderType, senderID)
	if err != nil {
		return Message{}, err
	}
	summary := quoted.Summary
	if quoted.RevokedAt != nil {
		summary = "该消息已被撤回"
	}
	result.ReplyTo = &Reply{
		ID: quoted.ID, Sender: Identity{ID: senderID, Name: senderName, Type: quoted.SenderType},
		Seq: quoted.Seq, Summary: summary,
	}
	return result, nil
}

func editableRevokedMessageBody(value store.Message, userID string) json.RawMessage {
	if value.RevokedAt == nil ||
		value.RevokedByUserID == nil ||
		*value.RevokedByUserID != userID ||
		value.SenderType != store.MessageSenderTypeUser ||
		value.SenderID == nil ||
		*value.SenderID != userID {
		return nil
	}

	var envelope struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(value.Body, &envelope); err != nil {
		return nil
	}
	if envelope.Type != "text" && envelope.Type != "markdown" {
		return nil
	}

	return append(json.RawMessage(nil), value.Body...)
}

func findVisibleReplyToMessageForUser(db *gorm.DB, conversationID, messageID, userID string) (store.Message, bool, error) {
	member, err := requireReadableConversationMember(db, userID, conversationID)
	if err != nil {
		return store.Message{}, false, err
	}
	visibleFromSeq := member.HistoryVisibleFromSeq
	if visibleFromSeq < 1 {
		visibleFromSeq = 1
	}
	if store.MessagePartitioningEnabled(db) {
		var registry store.MessageRegistry
		err = applyOnlineStoredMessageWindow(db).Where(
			"id = ? AND conversation_id = ? AND deleted_at IS NULL AND seq >= ?",
			messageID, conversationID, visibleFromSeq,
		).Limit(1).Take(&registry).Error
		if err == nil {
			value, loadErr := store.LoadMessageByRegistry(messageStorageContext(db), db, registry)
			return value, loadErr == nil, loadErr
		}
	} else {
		var value store.Message
		err = applyOnlineStoredMessageWindow(db).Where(
			"id = ? AND conversation_id = ? AND deleted_at IS NULL AND seq >= ?",
			messageID, conversationID, visibleFromSeq,
		).Limit(1).Take(&value).Error
		if err == nil {
			return value, true, nil
		}
	}
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return store.Message{}, false, nil
	}
	return store.Message{}, false, err
}

func messageSenderName(db *gorm.DB, senderType, senderID string) (string, error) {
	switch senderType {
	case store.MessageSenderTypeUser:
		var user store.User
		if err := db.Select("id", "name").First(&user, "id = ?", senderID).Error; err != nil {
			return "", err
		}
		return user.Name, nil
	case store.MessageSenderTypeApp:
		var app store.App
		err := db.Unscoped().Select("id", "name").First(&app, "id = ?", senderID).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return "应用", nil
		}
		if err != nil {
			return "", err
		}
		if app.Name == "" {
			return "应用", nil
		}
		return app.Name, nil
	case store.MessageSenderTypeSystem:
		return "系统", nil
	default:
		return "", nil
	}
}

func mapHistoryAccessError(err error) error {
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return NotFoundError("会话不存在", err)
	}
	if errors.Is(err, errConversationAccessDenied) {
		return forbidden("无权访问会话", err)
	}
	return internalError(err)
}
