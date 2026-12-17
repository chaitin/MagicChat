package httpserver

import (
	"context"
	"time"

	"app/internal/realtime"
	"app/internal/store"
)

func (s *Server) runEntityChangeWorker(ctx context.Context) {
	ticker := time.NewTicker(250 * time.Millisecond)
	defer ticker.Stop()
	for {
		if err := s.dispatchEntityChanges(ctx); err != nil && ctx.Err() == nil {
			s.db.Logger.Error(ctx, "dispatch client entity changes: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *Server) dispatchEntityChanges(ctx context.Context) error {
	changes, err := s.entitySync.Pending(ctx)
	if err != nil {
		return err
	}
	onlineIDs := s.realtime.OnlineUserIDs()
	for _, change := range changes {
		if change.Type == "group" && s.groupAvatars != nil {
			s.groupAvatars.Schedule(change.EntityID, change.Event == "conversation.members.updated")
		}
		recipients, err := s.entitySync.Recipients(ctx, change, onlineIDs)
		if err != nil {
			return err
		}
		payload := map[string]interface{}{"revision": change.Revision, "updated_at": change.UpdatedAt}
		switch change.Type {
		case store.ClientDirectoryUsers:
			payload["scope"] = "users"
		case store.ClientDirectoryApps:
			payload["scope"] = "apps"
		case "user":
			payload["user_id"] = change.EntityID
			var user store.User
			if err := s.db.WithContext(ctx).Select("updated_at").Take(&user, "id = ?", change.EntityID).Error; err == nil {
				// Legacy clients compare this timestamp with /users/resolve.
				payload["updated_at"] = user.UpdatedAt
			}
			if s.accounts != nil {
				s.accounts.InvalidateProfile(change.EntityID)
			}
		case "app":
			payload["app_id"] = change.EntityID
		default:
			payload["conversation_id"] = change.EntityID
		}
		event := realtime.NewEvent(change.Event, payload)
		switch change.Type {
		case store.ClientDirectoryApps:
			// 仅 V2 给已获通知权限的账号指明受影响的应用，不能使其他应用的在途查询失效。
			event = event.WithV2("personal_state", change.Event, "", 0, map[string]any{"scope": "apps", "app_id": change.EntityID})
		case "group.access":
			event = event.WithV2("personal_state", change.Event, change.EntityID, 0, map[string]any{"conversation_id": change.EntityID, "access_revoked": true})
		case "user", "app", "group":
			name := change.Event
			if change.Type == "group" {
				name = "group.updated"
			}
			event = event.WithV2("entity", name, "", 0, map[string]any{"id": change.EntityID, "type": change.Type, "version": change.Revision})
		}
		s.realtime.SendToUsers(recipients, event)
		if err := s.entitySync.Acknowledge(ctx, change); err != nil {
			return err
		}
	}
	return nil
}
