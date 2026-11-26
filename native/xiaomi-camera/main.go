package main

import (
	"io"
	"os"

	"github.com/AlexxIT/go2rtc/internal/api"
	"github.com/AlexxIT/go2rtc/internal/app"
	"github.com/AlexxIT/go2rtc/internal/rtsp"
	"github.com/AlexxIT/go2rtc/internal/streams"
	"github.com/AlexxIT/go2rtc/internal/xiaomi"
)

// The host passes loopback listeners as inline configuration. The process
// holds camera session parameters only in memory and exits with its host.
func main() {
	app.Version = "1.9.15"
	app.Init()
	api.Init()
	streams.Init()
	rtsp.Init()
	xiaomi.Init()
	_, _ = io.Copy(io.Discard, os.Stdin)
}
