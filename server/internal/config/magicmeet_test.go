package config

import "testing"

func TestMeetingURLCanonicalOrigin(t *testing.T) {
	for input, want := range map[string]string{
		"HTTPS://MEET.EXAMPLE:443/":     "https://meet.example",
		" https://Meet.Example:443/ ":   "https://meet.example",
		"https://MEET.EXAMPLE:8443":     "https://meet.example:8443",
		"http://LOCALHOST:80":           "http://localhost",
		"http://MEET.EXAMPLE:80/":       "http://meet.example",
		" http://10.10.4.141:18084/ ":   "http://10.10.4.141:18084",
		"http://[2001:DB8::1]:8080":     "http://[2001:db8::1]:8080",
		"https://meet.example:00443":    "https://meet.example",
		"https://[2001:DB8:0:0::1]:443": "https://[2001:db8::1]",
		"https://例子.测试":                 "https://xn--fsqu00a.xn--0zwm56d",
	} {
		got, err := NormalizeMagicMeetURL(input)
		if err != nil || got != want {
			t.Errorf("%q = %q %v, want %q", input, got, err, want)
		}
	}
	for _, input := range []string{"ftp://meet.example", "http://meet.example:65536", "http://user@meet.example", "http://meet.example/path", "https://meet.example:65536", "https://user@meet.example", "https://meet.example/path", "https://meet.example?", "https://meet.example#", "https://meet.example\\path"} {
		if _, err := NormalizeMagicMeetURL(input); err == nil {
			t.Errorf("accepted %q", input)
		}
	}
}
