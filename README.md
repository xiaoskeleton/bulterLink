# ButlerLink

An AI home butler that automatically links your devices so they can work together.

ButlerLink connects household terminals across Android, iPhone, Windows, and macOS. It combines smart-home controls, voice interaction, video understanding, and household memory across devices.

- Trusted household devices discover each other on the local network and synchronize configuration, events, and household profiles.
- The shared control interface can manage devices connected through Xiaomi Home and Home Assistant.
- Model routing supports local, peer-hosted, and cloud models. The [Agent gateway](docs/agent-gateway-v1.md) documents how to connect an external agent.
- Video processing uses local change detection before model analysis. Original recordings stay on the recorder and can be read on demand.

## Interface language

Open **System → Settings → Interface language** to switch between English and Simplified Chinese on this terminal. On first use, a reported mainland China region selects Chinese. Other reported regions select English. If the region is unavailable, setup starts in English and offers **English** and **中文** before household setup.

## Source layout

| Path | Contents |
| --- | --- |
| `app/src/main/java` | Android app and native mesh node |
| `app/src/main/assets` | Shared control interface, agent prompts, and tool schemas |
| `desktop/src` | Windows desktop node and web server |
| `desktop/web` | Desktop browser integration |
| `desktop/tests` | Desktop regression tests |

## License

Project source code is provided under the [Apache License 2.0](LICENSE). Model files are downloaded separately under their upstream terms. Third-party media and data retain the licenses in the [third-party notices](THIRD_PARTY_NOTICES.md).

## Development

The desktop node uses Node.js 24+ and SQLite. Run `npm --prefix desktop test` from the repository root for the tracked desktop tests. Media tests generate images and audio/video clips with FFmpeg. Install FFmpeg or set `BUTLERMESH_FFMPEG` to its executable. The keyframe sheet test also uses Pillow in `desktop/.venv`. APK publication tests use synthetic bytes and exercise deployment after verification. Media and local speech features use a Python environment at `desktop/.venv` with the packages required by the worker being used, including `imageio-ffmpeg`, Pillow, NumPy, OpenCV, and sherpa-onnx.

The Android build uses JDK 17, Gradle 8.9, and Android SDK 34. Configure the SDK locally and supply the AAR and JAR dependencies named in `app/build.gradle`. Native model libraries, model weights, and release signing configuration are provisioned separately. `build.ps1` uses the original Windows development environment paths. Use your own toolchain paths or invoke Gradle directly from a configured environment.

Keep household data, installation credentials, signing material, and runtime databases outside version control. Use a fresh household and separate credentials for development.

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

## 家庭 Wiki

在「人员 → 家庭档案」里展开家庭 Wiki，在人员或物品的「详细档案」里展开个体 Wiki。在详细资料右侧切到 Wiki 后加载目录，点击文件才读取正文。工具栏提供新建文件和新建目录，文件和目录行可删除。可以按名称搜索和编辑正文。保存会比较文件版本，目录索引由系统随正文一起提交。

- 家庭级补充放在 `家庭/`，人员和物品分别放在 `个体/人员/` 和 `个体/物品/`。一个家庭共用一套 Git 历史，由在线主设备协调写入。电脑和 Android 保存 Git 副本，iPhone 使用家庭内在线的 Wiki 节点。
- 文件和目录用主题或季节、月份等有意义的名称。每页最多 4,000 字、60 行，每目录 24 个直接子项。每层 `index.md` 由系统维护。旧资料在家庭 Wiki 中可查，原文保留。
- `wiki.check` 接受 `ls`、`find`、`cat`、`grep`、`stat`、`refs`。在 `wiki.maintain` 中用 `write` 和文件时钟编辑，用 `refresh-links` 加实体类型和 ID 更新显示名称。引用格式是 `[名称](entity:person/稳定ID)`，也支持 `object`、`device`、`room`。包含斜杠等字符的 ID 需要 URL 编码。个体详情页也提供更新引用名称的入口。
- 处理 Agent 初始只看简短目录索引，按需查文件。归档 Agent 暂存有来源的短记录或小结，随 `finish_archive` 一起提交。直接观察、住户明确报告、住户明确确认未发生、未观测从而无法判断，分别记录。用证据链接指回事件，现有事件库和实体档案继续保留职责。
