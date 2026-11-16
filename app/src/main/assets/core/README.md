# Shared kernel and platform adapters

The kernel exposes deterministic functions or state machines that receive plain data. Adapters supply the time, I/O results and events, then apply the returned decisions.

| Layer | Shared implementation and migration |
| --- | --- |
| Membership and coordination | `mesh-rules.js` defines majority, lease transitions and invitation validation for Windows/macOS (Node.js), Android (Rhino) and iPhone (JavaScriptCore). Legacy synchronization request construction is currently shared by desktop and iPhone. Transfer, durable logs, retries and peer discovery are platform I/O. |
| Video observation | `video-clip-gate.js` defines when frame scores start and end a clip. Desktop and Android use this gate. The Android adapter passes timestamps and scores and keeps JPEG frames native. The iPhone bundle includes the gate for future capture integration. JPEG extraction, recording and microphone capture belong in the platform adapters. |
| Household follow-up and audiovisual cues | `household-assist.js` evaluates task transitions, presence-independent delivery eligibility, aligned speaker evidence, gesture confirmation thresholds, and witnessed object entry. Android and desktop supply capture, trusted profiles, nearby playback and command routing. iPhone uses a trusted capable peer for the shared task interface. |
| Routing and household data | Model selection, fallback policy, archive eligibility, entity merging and retention decisions are candidates for the kernel. Extract one behavior at a time with existing behavior and protocol fixtures. HTTP/model clients, SQLite bindings, media files, encryption and secure storage stay platform-specific. |
| Onboarding and controls | The four platforms consume the same Web UI assets. The UI bridge handles native permissions and routes the same commands to the local node. |

Windows and macOS share one Node.js desktop node. Desktop capture, playback and Python environment paths have OS adapters. Android runs a Kotlin service with a WebView. iPhone provides a Swift node, a WKWebView bridge and the iOS lifecycle adapter. iPhone currently supports enrollment, sync and peer commands. Its camera, microphone, local models and monitoring require platform integration.
