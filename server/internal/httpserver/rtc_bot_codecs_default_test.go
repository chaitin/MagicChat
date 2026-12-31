//go:build !rtc_fixture_codecs

package httpserver

import (
	"fmt"

	lksdk "github.com/livekit/server-sdk-go/v2"
)

func rtcBotCodecOptions(profile string) ([]lksdk.ConnectOption, error) {
	if profile != "" && profile != "default" {
		return nil, fmt.Errorf("fixed codec profile requires the recorded fixture-codecs build")
	}
	return nil, nil
}
