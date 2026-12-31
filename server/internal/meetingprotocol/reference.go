package meetingprotocol

import "github.com/google/uuid"

// Reference is display metadata and an authorized navigation target. It does
// not claim that a started meeting is still running or grant access to it.
type Reference struct {
	SessionID       string `json:"session_id"`
	Purpose         string `json:"purpose"`
	Version         int64  `json:"version"`
	Kind            string `json:"kind,omitempty"`
	MediaMode       string `json:"media_mode,omitempty"`
	DurationSeconds *int64 `json:"duration_seconds,omitempty"`
}

func (r *Reference) Valid() bool {
	if r == nil {
		return true
	}
	if _, err := uuid.Parse(r.SessionID); err != nil {
		return false
	}
	return r.Version > 0 && (r.Purpose == "call_started" || r.Purpose == "meeting_started" || r.Purpose == "session_ended") && (r.Kind == "" || r.Kind == "call" || r.Kind == "meeting") && (r.MediaMode == "" || r.MediaMode == "audio" || r.MediaMode == "video") && (r.DurationSeconds == nil || *r.DurationSeconds >= 0)
}
