package rtcaccess

type Error struct {
	Code       string
	Status     int
	RetryAfter int
}

func (e *Error) Error() string           { return e.Code }
func fail(code string, status int) error { return &Error{Code: code, Status: status} }

type Member struct {
	Avatar string `json:"avatar"`
	UserID string `json:"user_id"`
	Name   string `json:"name"`
}

type TargetView struct {
	Conversations []string
	Members       []Member
}

// Conversation and Membership expose only the RTC authorization facts.
type Conversation struct {
	ID   string
	Kind string
}
type Membership struct{ Role string }
