package httpserver

import (
	"context"
	"time"

	"app/internal/store"

	contracts "app/internal/meetingprotocol"
)

func (s *Server) runMeetingEvents(ctx context.Context, cursor int64) {
	ticker := time.NewTicker(250 * time.Millisecond)
	defer ticker.Stop()
	for {
		next, err := s.dispatchMeetingEvents(ctx, cursor)
		cursor = next
		if err != nil && ctx.Err() == nil {
			s.db.Logger.Error(ctx, "dispatch integrated RTC events: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *Server) dispatchMeetingEvents(ctx context.Context, cursor int64) (int64, error) {
	var rows []store.RTCIntegrationEvent
	if err := s.db.WithContext(ctx).Where("seq>?", cursor).Order("seq").Limit(256).Find(&rows).Error; err != nil {
		return cursor, err
	}
	for _, row := range rows {
		event := contracts.Event{Contract: contracts.NotificationVersion, ID: row.ID, IntegrationID: row.IntegrationID, SessionID: row.SessionID, Event: row.Event, Version: row.Version, Payload: row.Payload, CreatedAt: row.CreatedAt}
		if err := s.notifyMeetingEvent(event); err != nil {
			return cursor, err
		}
		cursor = row.Seq
	}
	return cursor, nil
}
