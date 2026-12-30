package rtcintegration

import (
	messageapp "app/internal/application/message"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"app/internal/store"

	contracts "app/internal/meetingprotocol"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type EventReceiver struct {
	DB            *gorm.DB
	IntegrationID string
	WriteMessage  NotificationWriter
}

func (s *EventReceiver) Receive(ctx context.Context, event contracts.Event) error {
	if event.Contract != contracts.NotificationVersion || event.IntegrationID != s.IntegrationID || event.Version < 1 || event.CreatedAt.After(time.Now().Add(30*time.Second)) {
		return errors.New("invalid integration event")
	}
	if event.SessionID == "" && !strings.HasPrefix(event.Event, "rtc.") {
		event.SessionID = event.ID
	}
	for _, id := range []string{event.ID, event.SessionID} {
		if _, err := uuid.Parse(id); err != nil {
			return errors.New("invalid event reference")
		}
	}
	err := s.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if tx.Dialector.Name() == "postgres" {
			if err := tx.Exec("SELECT pg_advisory_xact_lock(?)", int64(0x4d4352494e)).Error; err != nil {
				return err
			}
		}
		var existing int64
		if err := tx.Model(&store.RTCIntegrationInbox{}).Where("id=?", event.ID).Count(&existing).Error; err != nil {
			return err
		}
		if existing > 0 {
			return nil
		}
		if !strings.HasPrefix(event.Event, "rtc.") {
			if event.Event == "" || len(event.Event) > 120 || len(event.Recipients) > 100 || !json.Valid(event.Payload) {
				return errors.New("invalid event")
			}
			for _, id := range event.Recipients {
				if _, err := uuid.Parse(id); err != nil {
					return errors.New("invalid recipient")
				}
			}
			var users []string
			if len(event.Recipients) > 0 {
				if err := tx.Model(&store.User{}).Where("id IN ? AND status='active'", event.Recipients).Pluck("id", &users).Error; err != nil {
					return err
				}
			}
			var content struct {
				Notification *EventNotification `json:"notification"`
			}
			if err := json.Unmarshal(event.Payload, &content); err != nil {
				return err
			}
			messageID := ""
			if content.Notification != nil {
				if _, err := s.recordMessage(ctx, tx, content.Notification, event.ID, event.IntegrationID, "", "", 0); err != nil {
					code := messageapp.ErrorCodeOf(err)
					if code != messageapp.CodeForbidden && code != messageapp.CodeNotFound && code != messageapp.CodeDirectFriendshipRequired && code != messageapp.CodeDirectMessageUnavailable {
						return err
					}
				} else {
					messageID = event.ID
				}
			}
			payload, _ := json.Marshal(map[string]any{"user_ids": users, "content": event.Payload, "message_id": messageID})
			if err := tx.Create(&store.RTCIntegrationInbox{ID: event.ID, IntegrationID: event.IntegrationID, SessionID: event.SessionID, Event: event.Event, Version: event.Version, CreatedAt: event.CreatedAt, ProcessedAt: time.Now().UTC()}).Error; err != nil {
				return err
			}
			return tx.Create(&store.RTCIntegrationEvent{ID: event.ID, IntegrationID: event.IntegrationID, SessionID: event.SessionID, Event: event.Event, Version: event.Version, Payload: payload, CreatedAt: event.CreatedAt}).Error
		}
		var payload struct {
			Delivery struct {
				Deliverable     bool     `json:"deliverable"`
				Version         int64    `json:"version"`
				DisabledDevices []string `json:"disabled_devices"`
				ConversationID  string   `json:"conversation_id"`
			} `json:"delivery"`
			Notification *EventNotification `json:"notification"`
			Destinations []struct {
				ConversationID string `json:"conversation_id"`
				InviterID      string `json:"inviter_id"`
				TargetType     string `json:"target_type"`
				TargetID       string `json:"target_id"`
			} `json:"destinations"`
			Session           Session    `json:"session"`
			Invitation        Invitation `json:"invitation"`
			InvitationVersion int64      `json:"invitation_version"`
			CallUUID          string     `json:"call_uuid"`
			ExpiresAt         time.Time  `json:"expires_at"`
			ConversationID    string     `json:"conversation_id"`
			Purpose           string     `json:"purpose"`
			MessageID         string     `json:"message_id"`
		}
		if err := json.Unmarshal(event.Payload, &payload); err != nil {
			return err
		}
		if payload.Session.ID != event.SessionID || payload.Session.Version > event.Version {
			return errors.New("inconsistent session event")
		}
		// Only the approved event service supplies destination hints. Recheck
		// current membership before storing delivery metadata, not meeting grants.
		if len(payload.Destinations) > 100 {
			return errors.New("too many event destinations")
		}
		for _, d := range payload.Destinations {
			if _, err := uuid.Parse(d.ConversationID); err != nil {
				return errors.New("invalid destination")
			}
			if _, err := uuid.Parse(d.InviterID); err != nil {
				return errors.New("invalid inviter")
			}
			var member int64
			if err := tx.Table("conversation_members m").Joins("JOIN conversations c ON c.id=m.conversation_id AND c.status='active'").Where("m.conversation_id=? AND m.member_id=? AND m.member_type='user' AND m.left_at IS NULL", d.ConversationID, d.InviterID).Count(&member).Error; err != nil {
				return err
			}
			if member == 0 {
				continue
			}
			row := store.RTCIntegrationTarget{IntegrationID: event.IntegrationID, SessionID: event.SessionID, ConversationID: d.ConversationID, InviterID: d.InviterID, TargetType: d.TargetType, TargetID: d.TargetID, UpdatedAt: time.Now().UTC()}
			if err := tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "integration_id"}, {Name: "session_id"}, {Name: "conversation_id"}}, DoUpdates: clause.AssignmentColumns([]string{"inviter_id", "target_type", "target_id", "updated_at"})}).Create(&row).Error; err != nil {
				return err
			}
		}
		var terminal store.RTCIntegrationTerminal
		ended := tx.Where("integration_id=? AND session_id=?", event.IntegrationID, event.SessionID).First(&terminal).Error == nil
		if payload.Session.Status == "ended" {
			row := store.RTCIntegrationTerminal{IntegrationID: event.IntegrationID, SessionID: event.SessionID, Version: event.Version, EndedAt: event.CreatedAt}
			if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&row).Error; err != nil {
				return err
			}
			ended = true
			// End is irreversible even when it arrives before the invitation event.
			if err := tx.Model(&store.RTCIntegrationInvitation{}).Where("session_id=? AND status='pending'", event.SessionID).Updates(map[string]any{"status": "ended", "version": event.Version}).Error; err != nil {
				return err
			}
			var invitations []store.RTCIntegrationInvitation
			if err := tx.Where("session_id=?", event.SessionID).Find(&invitations).Error; err != nil {
				return err
			}
			for _, i := range invitations {
				if err := cancelNotification(tx, i, event.CreatedAt); err != nil {
					return err
				}
			}
		}
		var messageChange *store.ConversationEvent
		switch event.Event {
		case "rtc.invitation.created", "rtc.invitation.updated", "rtc.invitation.cancelled", "rtc.invitation.delivery":
			i := payload.Invitation
			if i.ID == "" || i.SessionID != event.SessionID || i.UserID == "" || payload.CallUUID != i.ID {
				return fmt.Errorf("invalid invitation event: id=%t session=%t recipient=%t call=%t", i.ID != "", i.SessionID == event.SessionID, i.UserID != "", payload.CallUUID == i.ID)
			}
			id := uuid.NewSHA1(uuid.NameSpaceOID, []byte(i.ID+":"+event.Event)).String()
			if event.Event == "rtc.invitation.updated" || event.Event == "rtc.invitation.delivery" {
				id = uuid.NewSHA1(uuid.NameSpaceOID, []byte(fmt.Sprintf("%s:%s:%d", i.ID, event.Event, payload.InvitationVersion))).String()
			}
			if payload.InvitationVersion != event.Version || id != event.ID {
				return errors.New("invalid notification ID")
			}
			var previous store.RTCIntegrationInvitation
			lookup := tx.Where("invitation_id=?", i.ID).First(&previous).Error
			if lookup == nil && (previous.SessionID != i.SessionID || previous.UserID != i.UserID || previous.IntegrationID != event.IntegrationID) {
				return errors.New("invitation identity mismatch")
			}
			if lookup != nil && !errors.Is(lookup, gorm.ErrRecordNotFound) {
				return lookup
			}
			terminalInvite := lookup == nil && previous.Status != "pending"
			if !terminalInvite && (lookup != nil || (event.Event != "rtc.invitation.delivery" && previous.Version < payload.InvitationVersion)) {
				row := store.RTCIntegrationInvitation{InvitationID: i.ID, IntegrationID: event.IntegrationID, SessionID: i.SessionID, UserID: i.UserID, InviterID: i.InviterID, CallUUID: i.ID, Version: payload.InvitationVersion, Status: i.Status, ExpiresAt: i.ExpiresAt}
				row.Deliverable, row.DeliveryVersion, row.DisabledDevices, row.ConversationID = previous.Deliverable, previous.DeliveryVersion, previous.DisabledDevices, previous.ConversationID
				if event.Event == "rtc.invitation.delivery" {
					row.Version = payload.Session.Version
				}
				if event.Event == "rtc.invitation.cancelled" && row.Status == "pending" {
					row.Status = "cancelled"
				}
				if ended {
					row.Status = "ended"
				}
				if !row.ExpiresAt.After(time.Now().UTC()) {
					row.Status = "expired"
				}
				if lookup == nil {
					row.ExpiresAt = previous.ExpiresAt
				}
				if err := tx.Omit("ConversationID").Save(&row).Error; err != nil {
					return err
				}
				previous = row
			}
			if payload.Delivery.Version > previous.DeliveryVersion {
				disabled, _ := json.Marshal(payload.Delivery.DisabledDevices)
				updates := map[string]any{"deliverable": payload.Delivery.Deliverable, "delivery_version": payload.Delivery.Version, "disabled_devices": disabled, "conversation_id": nil}
				if payload.Delivery.ConversationID != "" {
					updates["conversation_id"] = payload.Delivery.ConversationID
				}
				if err := tx.Model(&store.RTCIntegrationInvitation{}).Where("invitation_id=?", i.ID).Updates(updates).Error; err != nil {
					return err
				}
			}
			if event.Event == "rtc.invitation.cancelled" || ended || previous.Status != "pending" {
				if err := cancelNotification(tx, previous, event.CreatedAt); err != nil {
					return err
				}
			} else if event.Event == "rtc.invitation.created" && !event.CreatedAt.Before(time.Now().Add(-24*time.Hour)) {
				notification := store.RTCNotification{
					ID: event.ID, SessionID: i.SessionID, InvitationID: i.ID, UserID: i.UserID,
					Event: event.Event, IsCall: payload.Session.Kind == "call", CreatedAt: event.CreatedAt, ExpiresAt: i.ExpiresAt,
				}
				if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&notification).Error; err != nil {
					return err
				}
			}
		case "rtc.message.intent":
			if payload.Purpose != "meeting_started" && payload.Purpose != "call_started" && payload.Purpose != "session_ended" {
				return errors.New("invalid message purpose")
			}
			if payload.ConversationID == "" || payload.Purpose == "" {
				return errors.New("invalid message intent")
			}
			messageID := payload.MessageID
			payload.MessageID = ""
			if !ended || payload.Purpose == "session_ended" {
				var target store.RTCIntegrationTarget
				if err := tx.Where("integration_id=? AND session_id=? AND conversation_id=?", event.IntegrationID, event.SessionID, payload.ConversationID).First(&target).Error; err != nil {
					return err
				}
				var valid int64
				if err := tx.Table("conversations c").Joins("JOIN conversation_members m ON m.conversation_id=c.id AND m.member_type='user' AND m.member_id=? AND m.left_at IS NULL", target.InviterID).Where("c.id=? AND c.status='active'", target.ConversationID).Count(&valid).Error; err != nil {
					return err
				}
				if valid > 0 {
					if payload.Notification == nil || payload.Notification.ConversationID != payload.ConversationID {
						return errors.New("inconsistent meeting card destination")
					}
					result, err := s.recordMessage(ctx, tx, payload.Notification, messageID, event.IntegrationID, event.SessionID, payload.Purpose, event.Version)
					if err != nil {
						code := messageapp.ErrorCodeOf(err)
						if code == messageapp.CodeForbidden || code == messageapp.CodeNotFound || code == messageapp.CodeDirectFriendshipRequired || code == messageapp.CodeDirectMessageUnavailable {
							payload.MessageID = ""
						} else {
							return err
						}
					} else if result.Created || result.Change.Seq > 0 {
						payload.MessageID = result.Message.ID
						if result.Change.Seq > 0 {
							messageChange = &result.Change
						}
					}
				}
			}
		case "rtc.session.updated", "rtc.session.ended", "rtc.connection.updated", "rtc.share.updated":
		default:
			return errors.New("unsupported integration event")
		}
		row := store.RTCIntegrationInbox{ID: event.ID, IntegrationID: event.IntegrationID, SessionID: event.SessionID, Event: event.Event, Version: event.Version, CreatedAt: event.CreatedAt, ProcessedAt: time.Now().UTC()}
		if err := tx.Create(&row).Error; err != nil {
			return err
		}
		// The advisory lock above serializes allocation through commit, so a
		// replica advancing its sequence cursor cannot skip a late commit.
		broadcast, err := json.Marshal(map[string]any{"message_id": payload.MessageID, "change": messageChange})
		if err != nil {
			return err
		}
		return tx.Create(&store.RTCIntegrationEvent{ID: event.ID, IntegrationID: event.IntegrationID, SessionID: event.SessionID, Event: event.Event, Version: event.Version, Payload: broadcast, CreatedAt: event.CreatedAt}).Error
	})
	return err
}
func cancelNotification(tx *gorm.DB, i store.RTCIntegrationInvitation, now time.Time) error {
	if i.InvitationID == "" {
		return nil
	}
	var count int64
	if err := tx.Model(&store.RTCNotification{}).Where("invitation_id=? AND event='rtc.invitation.created'", i.InvitationID).Count(&count).Error; err != nil {
		return err
	}
	if count == 0 {
		return nil
	}
	n := store.RTCNotification{ID: uuid.NewSHA1(uuid.NameSpaceOID, []byte(i.InvitationID+":rtc.invitation.cancelled")).String(), SessionID: i.SessionID, InvitationID: i.InvitationID, UserID: i.UserID, Event: "rtc.invitation.cancelled", CreatedAt: now, ExpiresAt: time.Now().UTC().Add(30 * time.Second)}
	return tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&n).Error
}
