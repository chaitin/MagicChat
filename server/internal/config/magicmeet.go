package config

import (
	"fmt"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"

	"golang.org/x/net/idna"
)

type MagicMeetConfig struct {
	PublicURL string
	Enabled   bool
}

func loadMagicMeet() (MagicMeetConfig, error) {
	value, err := NormalizeMagicMeetURL(os.Getenv("MAGICMEET_PUBLIC_URL"))
	return MagicMeetConfig{PublicURL: value, Enabled: value != ""}, err
}

func NormalizeMagicMeetURL(raw string) (string, error) {
	raw = strings.TrimRight(strings.TrimSpace(raw), "/")
	if raw == "" {
		return "", nil
	}
	u, err := url.Parse(raw)
	if err != nil || len(raw) > 2048 || u.Hostname() == "" || u.Path != "" || u.Opaque != "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || strings.ContainsAny(raw, "*#\\") {
		return "", fmt.Errorf("meeting URL must be an HTTP(S) origin")
	}
	u.Scheme = strings.ToLower(u.Scheme)
	host := strings.ToLower(u.Hostname())
	if ip := net.ParseIP(host); ip != nil {
		host = ip.String()
	} else {
		host, err = idna.Lookup.ToASCII(host)
		if err != nil {
			return "", fmt.Errorf("invalid meeting hostname: %w", err)
		}
	}
	if u.Scheme != "https" && u.Scheme != "http" {
		return "", fmt.Errorf("meeting URL must be an HTTP(S) origin")
	}
	port := u.Port()
	if port != "" {
		number, err := strconv.Atoi(port)
		if err != nil || number < 1 || number > 65535 {
			return "", fmt.Errorf("invalid meeting port")
		}
		port = strconv.Itoa(number)
		if (u.Scheme == "https" && port == "443") || (u.Scheme == "http" && port == "80") {
			port = ""
		}
	}
	if port != "" {
		u.Host = net.JoinHostPort(host, port)
	} else if strings.Contains(host, ":") {
		u.Host = "[" + host + "]"
	} else {
		u.Host = host
	}
	return u.String(), nil
}
