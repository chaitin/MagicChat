// Package meetingprotocol defines notification payloads accepted by the host.
package meetingprotocol

import (
	"encoding/json"
	"time"
)

const NotificationVersion = "notifications-v1"

type Event struct {
	Recipients    []string        `json:"recipients,omitempty"`
	Contract      string          `json:"contract"`
	ID            string          `json:"event_id"`
	IntegrationID string          `json:"integration_id"`
	SessionID     string          `json:"session_id"`
	Event         string          `json:"event"`
	Version       int64           `json:"version"`
	CreatedAt     time.Time       `json:"created_at"`
	Payload       json.RawMessage `json:"payload"`
}
