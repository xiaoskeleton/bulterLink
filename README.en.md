# ButlerLink

[简体中文](README.md) · [Feature guide (Chinese)](docs/feature-guide/index.md) · [Architecture](docs/architecture.md) · [Issues](https://github.com/xiaoskeleton/bulterLink/issues)

ButlerLink is a self-hosted, open-source AI home assistant for spare phones, computers, and cameras. Android, iPhone, Windows, and macOS terminals can join one household to share live previews, event records, and object sightings. You can ask where something was last seen or set a short-term watch on a camera. Xiaomi Home and Home Assistant are optional integrations.

## How household video works

1. **Detect motion locally.** With the household video agent enabled, the camera collects about three seconds of frames after detecting a change. The shared core selects three high-change frames and the final frame.
2. **Screen for event changes.** A desktop coordinator compresses the frames into a 2×2 montage and adds the previous screening window's final frame when available. A lightweight image model returns `0` or `1`. Visible event starts, ends, and meaningful changes qualify for review.
3. **Review queued evidence.** Screening continues while the agent works. When it finishes, the coordinator combines queued windows. If the batch exceeds the inline image limit, the agent reads saved keyframes in chronological pages and links event updates to the camera, timestamp, and evidence.

Short-term attention uses a separate plan. Select a camera and describe what to watch for. ButlerLink proposes the review interval, visual criteria, and actions, which you can edit in Advanced Settings. The monitoring screen shows progress and model usage. [Household video setup](docs/harness-video.md#从源码启用) · [Short-term attention](docs/short-term-attention.md)

## Household memory

Events link back to observations and source cameras. Member, pet, and object profiles show related events, including where and when an object was last seen. Household and entity wikis supplement the structured records with concise, editable notes. [Household memory guide](docs/feature-guide/household-memory.md)

## Get started

```sh
git clone https://github.com/xiaoskeleton/bulterLink.git
cd bulterLink
```

| Platform | Start here |
| --- | --- |
| Windows | Install Node.js 24+ and run `.\desktop\start.ps1` in PowerShell. |
| macOS | Install Node.js 24+ and run `./desktop/start-mac.sh`. |
| Android | Check Releases for an APK or build from source with the dependencies listed below. |
| iPhone | Open `apple/ButlerMesh.xcodeproj` in Xcode and run the ButlerMesh scheme on a signed development device. |

Open the desktop console at `http://127.0.0.1:18900/` if the launcher does not open it. Create a household, configure a model route, and enable one camera. To add a device, connect it to the same LAN, choose to join the household, and approve the request on an existing terminal. [GitHub Releases](https://github.com/xiaoskeleton/bulterLink/releases) · [Full setup guide](README.md#安装)

## Interface language

Open **System → Settings → Interface language** to switch between English and Simplified Chinese on this terminal. On first use, a reported mainland China region selects Chinese. Other reported regions select English. If the region is unavailable, setup starts in English and offers **English** and **中文** before household setup.

## Source layout

| Path | Contents |
| --- | --- |
| `app/src/main/java` | Android app and native mesh node |
| `app/src/main/assets/core` | Shared mesh, media, and application rules |
| `app/src/main/assets` | Shared control interface, agent prompts, and tool schemas |
| `apple` | Native iPhone app and platform adapters |
| `desktop/src` | Windows and macOS nodes, household video coordination, and the web server |
| `desktop/web` | Desktop browser integration |
| `desktop/tests` | Desktop regression tests |

## License

Project source code is provided under the [Apache License 2.0](LICENSE). Model files are downloaded separately under their upstream terms. Third-party media and data retain the licenses in the [third-party notices](THIRD_PARTY_NOTICES.md).

## Development

The desktop node uses Node.js 24+ and SQLite. Run `npm --prefix desktop test` from the repository root for the tracked desktop tests. Media tests generate images and audio/video clips with FFmpeg. Install FFmpeg or set `BUTLERMESH_FFMPEG` to its executable. The keyframe sheet test also uses Pillow in `desktop/.venv`. APK publication tests use synthetic bytes and exercise deployment after verification. Media and local speech features use a Python environment at `desktop/.venv` with the packages required by the worker being used, including `imageio-ffmpeg`, Pillow, NumPy, OpenCV, and sherpa-onnx.

The Android build uses JDK 17, Gradle 8.9, and Android SDK 34. Configure the SDK locally and supply the AAR and JAR dependencies named in `app/build.gradle`. Native model libraries, model weights, and release signing configuration are provisioned separately. `build.ps1` uses the original Windows development environment paths. Use your own toolchain paths or invoke Gradle directly from a configured environment.

Keep household data, credentials, signing material, and runtime databases outside version control. Use an isolated household and test credentials for development. [Contribution guide](CONTRIBUTING.md)

## Optional local speech models

Open **Model resources → Local models** on the terminal that will run the model. Compatible entries offer one-click installation. SenseVoice, ERes2NetV2/Pyannote and Silero use the existing ONNX runtime. Paraformer INT8 is available on suitable ARM64 Android devices. MOSS Transcribe Diarize and the CUDA Graph edition of Qwen3-TTS use a Windows PC with an NVIDIA BF16-capable GPU. The resource page displays the recommended memory, GPU and storage for each entry.

The shared [model catalog](app/src/main/assets/local-models.json) contains upstream download locations, revisions and ONNX checksums. Android downloads and checks the files in app-private storage. Windows uses [the installer](desktop/src/install-local-model.py) to download the selected model and, for CUDA models, set up a separate Python environment under the node data directory. The Windows installer uses the desktop Python 3.10+ environment described above. Model files are not embedded in Android builds or committed to the repository. Existing app-private installations continue to work. On a fresh installation, choose a cloud route or install the optional local packs before enabling local speech. Model and Python environments stay outside version control.

A successful installation keeps the existing model order and adds compatible speech routes to the family, or moves the selected model first if requested. The information flow page can adjust the order later. Speaker identification and VAD run alongside the speech pipeline on the provider terminal.

## macOS desktop node

macOS runs the same desktop service and web console as Windows. With Node.js 24+
on your PATH, start it from the repository root:

```sh
./desktop/start-mac.sh
```

The Mac stores its runtime data in `~/Library/Application Support/ButlerMesh`.
On first launch, choose **加入家庭** and paste a fresh invitation from your
Windows or Android terminal on the same local network. The Mac uses the existing
encrypted mesh protocol on port 18890. If discovery does not find the inviting
terminal, restart using its LAN address and mesh port:

```sh
./desktop/start-mac.sh --peer http://192.168.1.10:18890
```

The local console opens at `http://127.0.0.1:18900/`. Press Ctrl-C in the launch
terminal to stop the node. Use `--no-browser` to suppress the browser or
`--isolated --no-models` to start a local development instance.

For local capture and playback, install an FFmpeg build with AVFoundation and
allow camera and microphone access for the launch terminal in macOS settings.
For local speech models and Python media processing, use a Python 3.10+
virtual environment at `desktop/.venv`:

```sh
python3 -m venv desktop/.venv
desktop/.venv/bin/python -m pip install imageio-ffmpeg Pillow NumPy opencv-python sherpa-onnx onnxruntime
```

Local ASR, VAD and speaker recognition also require the applicable model packs
from **Model resources → Local models**. The CUDA packs require Windows and a
compatible NVIDIA GPU.

## iPhone node

Open `apple/ButlerMesh.xcodeproj` in Xcode and run the ButlerMesh scheme on an
iPhone simulator or a signed development device. The app loads the same
interface and tool assets packaged by Android.

The iPhone advertises `_xiaoyun._tcp` on port 18880 while in the foreground.
Use **加入已有家庭** to find an updated Windows, Android or Mac node and send an
enrollment request, or paste an invitation. The existing household approves a
request from **设备 → 家庭终端**. The household key stays in the iPhone Keychain
and replicated operations stay in a local SQLite database.

Enable the camera and microphone in **设备 → 家庭终端** and grant iOS capture
permissions. With capture active, keep the app in the foreground. Capture
prevents automatic screen locking and stops when the app goes into the
background. An iPhone camera provides previews, local recordings and keyframes
for the same family video analysis used by updated Windows, Mac and Android
nodes with a configured vision route. Other family terminals can access
recordings while the iPhone is online.

Use the local model panel to install SenseVoice, ERes2NetV2 with Pyannote, and
Silero VAD for local transcription, speaker matching and speech detection.
Downloads are verified against the shared model catalog. An online household
ASR host can transcribe when the iPhone ASR model is unavailable. The simulator
can run the shared UI and network protocols. Camera capture requires an iPhone.

### Mac window video input

A Mac can bridge a visible player window to the existing external video input
format. The bridge matches one window by app bundle identifier and title.
Coordinates are normalized to the whole window, measured from the top left.

```sh
./desktop/start-mac-window-feed.sh com.xiaomi.mihome 米家 0.004,0.155,0.992,0.724
```

Keep the live player open at the calibrated size and allow macOS screen
recording for the launcher. The default stream is
`http://127.0.0.1:18938/living-room.mjpg`. Set the video input's processing
terminal to this Mac. The bridge starts capture when the local stream is
opened and releases it when the last reader disconnects. Press Ctrl-C in the
launcher to stop the bridge.

## Further documentation

See the [architecture overview](docs/architecture.md) for local-network coordination, video analysis, family events and profiles, task handling, and model routing. For remote access, start with [Internet access](docs/internet-access.md).
