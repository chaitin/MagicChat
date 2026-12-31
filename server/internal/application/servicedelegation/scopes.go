package servicedelegation

import (
	"strings"

	"app/internal/config"
)

// ScopeDefinition is display metadata, never an implicit resource approval.
type ScopeDefinition struct {
	Scope       string `json:"scope"`
	Description string `json:"description"`
}

// ScopeCatalog contains options for administrators, without granting any scope.
func ScopeCatalog() []ScopeDefinition {
	return append(MagicDocScopeCatalog(), MagicMeetScopeCatalog()...)
}

func validResourceScopes(serviceType string, scopes []string) bool {
	if !validScopes(scopes) {
		return false
	}
	for _, scope := range scopes {
		// The registered service type controls the catalog, independently of ID/audience.
		namespace := strings.ToLower(scope)
		if (serviceType == config.OIDCServiceDocument || strings.HasPrefix(namespace, "magicdoc.")) && !knownMagicDocScope(scope) {
			return false
		}
		if (serviceType == config.OIDCServiceMeeting || strings.HasPrefix(namespace, "magicmeet.")) && !knownMagicMeetScope(scope) {
			return false
		}
	}
	return serviceType == "" || serviceType == config.OIDCServiceGeneral || serviceType == config.OIDCServiceDocument || serviceType == config.OIDCServiceMeeting
}
