package httpserver

import (
	"os"
	"strconv"

	"golang.org/x/sys/unix"
)

// The SDK does not expose its ICE sockets. This opt-in test helper touches
// only this fixture process's IPv4/IPv6 UDP descriptors. It neither changes
// sysctls nor reaches into another process. Dup pins the socket while tuning
// so concurrent closes and descriptor reuse cannot redirect Setsockopt.
func rtcBotUDPReadBuffers(requested int) rtcBotSocketBuffers {
	result := rtcBotSocketBuffers{Supported: true}
	entries, err := os.ReadDir("/proc/self/fd")
	if err != nil {
		result.Errors++
		return result
	}
	for _, entry := range entries {
		fd, err := strconv.Atoi(entry.Name())
		if err != nil {
			continue
		}
		pinned, err := unix.Dup(fd)
		if err != nil {
			continue // Transient/closed descriptors are normal during ICE gathering.
		}
		func() {
			defer unix.Close(pinned)
			kind, err := unix.GetsockoptInt(pinned, unix.SOL_SOCKET, unix.SO_TYPE)
			if err != nil || kind != unix.SOCK_DGRAM {
				return
			}
			domain, err := unix.GetsockoptInt(pinned, unix.SOL_SOCKET, unix.SO_DOMAIN)
			if err != nil || (domain != unix.AF_INET && domain != unix.AF_INET6) {
				return
			}
			protocol, err := unix.GetsockoptInt(pinned, unix.SOL_SOCKET, unix.SO_PROTOCOL)
			if err != nil || protocol != unix.IPPROTO_UDP {
				return
			}
			before, err := unix.GetsockoptInt(pinned, unix.SOL_SOCKET, unix.SO_RCVBUF)
			if err != nil {
				result.Errors++
				return
			}
			if requested > 0 && before < requested {
				if err := unix.SetsockoptInt(pinned, unix.SOL_SOCKET, unix.SO_RCVBUF, requested); err != nil {
					result.Errors++
					return
				}
			}
			actual, err := unix.GetsockoptInt(pinned, unix.SOL_SOCKET, unix.SO_RCVBUF)
			if err != nil {
				result.Errors++
				return
			}
			if result.Sockets == 0 || actual < result.MinBytes {
				result.MinBytes = actual
			}
			result.MaxBytes = max(result.MaxBytes, actual)
			result.Sockets++
		}()
	}
	return result
}
