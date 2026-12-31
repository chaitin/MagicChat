package servicedelegation

import "testing"

func TestMagicMeetScopeCatalogAndValidation(t *testing.T) {
	expected := []string{
		"magicmeet.meetings.read", "magicmeet.meetings.create", "magicmeet.meetings.write", "magicmeet.meetings.end", "magicmeet.meetings.leave",
		"magicmeet.invitations.create", "magicmeet.invitations.respond", "magicmeet.participants.write", "magicmeet.participants.manage",
		"magicmeet.microphone.request", "magicmeet.microphone.respond", "magicmeet.links.read", "magicmeet.links.write",
		"magicmeet.preferences.read", "magicmeet.preferences.write",
	}
	catalog := MagicMeetScopeCatalog()
	if len(catalog) != len(expected) {
		t.Fatalf("meeting scope count = %d, want %d", len(catalog), len(expected))
	}
	for i, definition := range catalog {
		if definition.Scope != expected[i] || definition.Description == "" || !validResourceScopes("meeting", []string{definition.Scope}) {
			t.Fatalf("invalid meeting scope: %+v", definition)
		}
	}
	// Unsupported persistent/media operations cannot acquire credentials through
	// a custom audience, nor by misspelling a known service's scope namespace.
	for _, audience := range []string{"meeting", "general"} {
		for _, scope := range []string{"magicmeet.meetings.join", "magicmeet.meetings.takeover", "magicmeet.events.read", "magicmeet.media.connect", "magicmeet.guests.create", "magicmeet.recordings.read", "magicmeet.meetings.delete", "magicmeet.meetings.*", "MagicMeet.meetings.read", "magicmeet.meetings.Read"} {
			if validResourceScopes(audience, []string{scope}) {
				t.Fatalf("unsupported meeting scope accepted for %s: %s", audience, scope)
			}
		}
	}
	for _, scopes := range [][]string{nil, {}, {"magicmeet.meetings.read", "magicmeet.meetings.read"}, {"meetings.read"}, {"magicdoc.documents.read"}, {"magicmeet.meetings.read", "magicdoc.documents.read"}} {
		if validResourceScopes("meeting", scopes) {
			t.Fatalf("invalid or foreign scopes accepted: %v", scopes)
		}
	}
	if validResourceScopes("document", []string{"magicmeet.meetings.read"}) {
		t.Fatal("meeting permission entered document audience")
	}
	if !validResourceScopes("general", []string{"other.read"}) {
		t.Fatal("unrelated service lost its own scope namespace")
	}
	// Returned metadata is a copy; a management consumer cannot alter validation.
	catalog[0].Scope = "magicmeet.admin"
	if !validResourceScopes("meeting", []string{"magicmeet.meetings.read"}) || validResourceScopes("meeting", []string{"magicmeet.admin"}) {
		t.Fatal("caller mutated authoritative meeting scope catalog")
	}
	all := ScopeCatalog()
	seen := map[string]bool{}
	if len(all) != 34 {
		t.Fatalf("combined catalog = %d, want 34", len(all))
	}
	for _, definition := range all {
		if seen[definition.Scope] {
			t.Fatal("duplicate catalog scope")
		}
		seen[definition.Scope] = true
	}
	for _, scope := range expected {
		if !seen[scope] {
			t.Fatalf("meeting scope missing from management catalog: %s", scope)
		}
	}
	for _, definition := range MagicDocScopeCatalog() {
		if !seen[definition.Scope] {
			t.Fatal("document scope missing from combined catalog")
		}
	}
}
