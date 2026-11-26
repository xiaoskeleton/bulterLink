# Xiaomi camera transport

The desktop build embeds the upstream go2rtc Xiaomi P2P implementation in a small helper. The ButlerLink node obtains a signed camera session with its existing Xiaomi authorization. Only the assigned capture node contacts the camera. Camera session parameters are held in memory. Recordings, vision analysis and authenticated previews use the existing external input pipeline.

From the repository root, run `node tools/prepare-xiaomi-camera.mjs` with Go 1.26 or later to build and stage the helper and its MIT notice into `desktop/vendor/xiaomi-camera`. Build on each target architecture or supply the corresponding `GOOS` and `GOARCH` environment values before packaging. Run the build on each desktop release target to stage the appropriate executable.

On Windows, if the camera sends UDP replies from a different port, allow inbound camera UDP for the staged helper from the affected camera addresses on the household network. Ports used by the helper's loopback API and RTSP server remain local. Android and iOS use the authenticated mesh preview and do not advertise local Xiaomi ingest in this build.
