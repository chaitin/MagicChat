package auth

import "testing"

func TestOIDCCrossSiteTestModeRequiresExplicitOptInAndPrivateHTTPSIP(t *testing.T) {
	for _, flag := range []string{"", "false", "true", "TRUE"} {
		t.Run("flag="+flag, func(t *testing.T) {
			t.Setenv("MAGICDOC_TEST_CROSS_SITE_LOGIN", flag)
			for _, tc := range []struct {
				origin string
				local  bool
			}{
				{"https://10.10.6.234:8443", true},
				{"https://127.0.0.1:8443", true},
				{"https://[::1]:8443", true},
				{"http://10.10.6.234:8443", false},
				{"https://chat.example.com", false},
				{"https://8.8.8.8", false},
				{"https://user:pass@10.10.6.234", false},
				{"https://10.10.6.234/path", false},
				{"https://10.10.6.234?", false},
				{"https://10.10.6.234#fragment", false},
			} {
				if OIDCCrossSiteTestOrigin(tc.origin) != (tc.local && flag == "true") {
					t.Fatalf("unexpected test permission for %s", tc.origin)
				}
			}
		})
	}
}
