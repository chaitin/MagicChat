package bootstrap

import (
	"app/internal/appregistry"

	"gorm.io/gorm"
)

func ensureAssistantConversationMembership(db *gorm.DB) error {
	return db.Transaction(func(tx *gorm.DB) error {
		var changed []string
		if err := tx.Raw(`
			INSERT INTO conversation_members (conversation_id, member_type, member_id, role, joined_at, history_visible_from_seq)
			SELECT id, 'app', ?, 'member', CURRENT_TIMESTAMP, last_message_seq + 1
			FROM conversations c WHERE kind IN ('direct', 'group', 'app')
			AND NOT EXISTS (SELECT 1 FROM conversation_members m WHERE m.conversation_id=c.id
			    AND m.member_type='app' AND m.member_id=? AND m.left_at IS NULL)
			ON CONFLICT (conversation_id, member_type, member_id) DO UPDATE SET left_at = NULL
			WHERE conversation_members.left_at IS NOT NULL
			RETURNING conversation_id
		`, appregistry.AIAssistantAppID, appregistry.AIAssistantAppID).Scan(&changed).Error; err != nil {
			return err
		}
		// Bootstrap runs before the GORM entity hooks are installed. Update only
		// the groups changed by this statement, in the same transaction.
		for i := 0; i < len(changed); i += 500 {
			if err := tx.Exec(`
				INSERT INTO client_entity_changes (type,entity_id,recipient_id,revision,event,public,updated_at)
				SELECT 'group',id,'',1,'conversation.members.updated',visibility='public',CURRENT_TIMESTAMP
				FROM conversations WHERE kind='group' AND id IN ? ORDER BY id
				ON CONFLICT (type,entity_id,recipient_id) DO UPDATE SET
				revision=client_entity_changes.revision+1, event=excluded.event,
				public=client_entity_changes.public OR excluded.public, updated_at=excluded.updated_at
			`, changed[i:min(i+500, len(changed))]).Error; err != nil {
				return err
			}
		}
		return tx.Exec(`
			INSERT INTO conversation_topic_participants
				(conversation_id, participant_type, participant_id, joined_reason, joined_at, history_visible_from_seq, created_at, updated_at)
			SELECT t.conversation_id, 'app', ?, 'automatic', CURRENT_TIMESTAMP, c.last_message_seq + 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
			FROM conversation_topics t
			JOIN conversations c ON c.id = t.conversation_id
			JOIN conversations parent ON parent.id = t.parent_conversation_id
			JOIN conversation_members m ON m.conversation_id = parent.id AND m.member_type = 'app' AND m.member_id = ? AND m.left_at IS NULL
			WHERE 1 = 1
			ON CONFLICT (conversation_id, participant_type, participant_id) DO NOTHING
		`, appregistry.AIAssistantAppID, appregistry.AIAssistantAppID).Error
	})
}
