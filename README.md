# ButlerMesh AI

An AI home butler that automatically links your devices so they can work together.

ButlerMesh connects Android terminals and a Windows desktop node. It combines smart-home controls, voice interaction, video understanding, and household memory across devices.

- Trusted household devices discover each other on the local network and synchronize configuration, events, and household profiles.
- The shared control interface can manage devices connected through Xiaomi Home and Home Assistant.
- Model routing supports local, peer-hosted, and cloud models. The [Agent gateway](docs/agent-gateway-v1.md) documents how to connect an external agent.
- Video processing uses local change detection before model analysis. Original recordings stay on the recorder and can be read on demand.

## Source layout

| Path | Contents |
| --- | --- |
| `app/src/main/java` | Android app and native mesh node |
| `app/src/main/assets` | Shared control interface, agent prompts, and tool schemas |
| `desktop/src` | Windows desktop node and web server |
| `desktop/web` | Desktop browser integration |
| `desktop/tests` | Desktop regression tests |

## Development

The desktop node uses Node.js 24+ and SQLite. Run `npm test` from `desktop` for the tracked desktop tests. Media and local speech features use a Python environment at `desktop/.venv` with the packages required by the worker being used, including `imageio-ffmpeg`, Pillow, NumPy, OpenCV, and sherpa-onnx.

The Android build uses JDK 17, Gradle 8.9, and Android SDK 34. Configure the SDK locally and supply the AAR and JAR dependencies named in `app/build.gradle`. Native model libraries, model weights, and release signing configuration are provisioned separately. `build.ps1` uses the original Windows development environment paths. Use your own toolchain paths or invoke Gradle directly from a configured environment.

Keep household data, installation credentials, signing material, and runtime databases outside version control. Use a fresh household and separate credentials for development.

## Optional local speech models

Open **Model resources → Local models** on the terminal that will run the model. Compatible entries offer one-click installation. SenseVoice, ERes2NetV2/Pyannote and Silero use the existing ONNX runtime. Paraformer INT8 is available on suitable ARM64 Android devices. MOSS Transcribe Diarize and the CUDA Graph edition of Qwen3-TTS use a Windows PC with an NVIDIA BF16-capable GPU. The resource page displays the recommended memory, GPU and storage for each entry.

The shared [model catalog](app/src/main/assets/local-models.json) contains upstream download locations, revisions and ONNX checksums. Android downloads and checks the files in app-private storage. Windows uses [the installer](desktop/src/install-local-model.py) to download the selected model and, for CUDA models, set up a separate Python environment under the node data directory. The Windows installer uses the desktop Python 3.10+ environment described above. Model weights and Python environments stay outside version control.

A successful installation keeps the existing model order and adds compatible speech routes to the family, or moves the selected model first if requested. The information flow page can adjust the order later. Speaker identification and VAD run alongside the speech pipeline on the provider terminal.
