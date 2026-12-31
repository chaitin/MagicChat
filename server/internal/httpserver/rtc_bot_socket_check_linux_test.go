package httpserver

import (
	"net"
	"testing"

	"golang.org/x/sys/unix"
)

func TestRTCBotSocketBufferAppliesToUDPOnly(t *testing.T) {
	udp, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer udp.Close()
	if err = udp.SetReadBuffer(4096); err != nil {
		t.Fatal(err)
	}
	tcp, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer tcp.Close()
	udpRaw, err := udp.SyscallConn()
	if err != nil {
		t.Fatal(err)
	}
	tcpRaw, err := tcp.SyscallConn()
	if err != nil {
		t.Fatal(err)
	}
	readBuffer := func(conn unixRawConn) int {
		value := 0
		if err := conn.Control(func(fd uintptr) { value, err = unix.GetsockoptInt(int(fd), unix.SOL_SOCKET, unix.SO_RCVBUF) }); err != nil {
			t.Fatal(err)
		}
		if err != nil {
			t.Fatal(err)
		}
		return value
	}
	udpBefore, tcpBefore := readBuffer(udpRaw), readBuffer(tcpRaw)
	observed := rtcBotUDPReadBuffers(0)
	if !observed.Supported || observed.Sockets == 0 || readBuffer(udpRaw) != udpBefore {
		t.Fatal("observe-only changed UDP buffer")
	}
	result := rtcBotUDPReadBuffers(64 * 1024)
	if result.Errors != 0 || result.Sockets == 0 || readBuffer(udpRaw) < 64*1024 {
		t.Fatalf("buffer not applied: %+v", result)
	}
	if readBuffer(tcpRaw) != tcpBefore {
		t.Fatal("UDP tuning changed TCP buffer")
	}
}

type unixRawConn interface{ Control(func(uintptr)) error }
