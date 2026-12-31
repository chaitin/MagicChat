//go:build !linux

package httpserver

func rtcBotUDPReadBuffers(int) rtcBotSocketBuffers {
	return rtcBotSocketBuffers{}
}
