# Third-party notices

## Miloco

Xiaomi Miloco was a design reference for filtering frames on-device before model analysis. ButlerMesh's gate includes its own luma sampling, exposure normalization, masks, regional scoring, and state handling. This repository does not distribute the Miloco package or MiMo model weights under its license. The reference does not imply affiliation with Xiaomi.

- [Miloco visual-gating reference](https://github.com/XiaoMi/xiaomi-miloco/blob/main/backend/miloco/src/miloco/perception/engine/gate/visual_gate.py)
- [Xiaomi Miloco license](https://github.com/XiaoMi/xiaomi-miloco/blob/main/LICENSE.md)

## EasyTier

The desktop distribution uses the upstream EasyTier v2.6.4 core as a separate bundled program and pins the upstream release checksums. EasyTier is licensed under LGPL-3.0. Keep its binaries and applicable license notices together in a desktop distribution.

- [Corresponding upstream source and license](https://github.com/EasyTier/EasyTier/tree/v2.6.4)
- [Release packages and checksums](https://github.com/EasyTier/EasyTier/releases/expanded_assets/v2.6.4)

## go2rtc Xiaomi camera transport

ButlerLink builds its local camera helper from the go2rtc v1.9.15 Go module. go2rtc is copyright 2022 Alexey Khit under the MIT License. Distributions containing the camera helper include the original copyright and permission notice. The Go module checksums are pinned in `native/xiaomi-camera/go.sum`.

- [Corresponding upstream source](https://github.com/AlexxIT/go2rtc/tree/v1.9.15)
- [Included MIT license](native/xiaomi-camera/LICENSE.go2rtc)

## Assets

- [Landscape photo and video authors, sources, licenses, and changes](app/src/main/assets/standby-scenes/ATTRIBUTION.md)
- [Chinese name readings data license](app/src/main/assets/speech-name-readings.LICENSE.txt)

## Separately installed models and build dependencies

The [model catalog](app/src/main/assets/local-models.json) identifies upstream repositories and download metadata. Each model remains subject to its own upstream terms. Model files, cloud credentials, and household data are not part of the source release or APK. Use the downloads and revisions identified in the catalog after reviewing the corresponding upstream licenses.

The app and desktop have dependencies listed in their build and setup instructions. Each third-party dependency retains its own license. Build with dependencies obtained from upstream sources and include their applicable notices when distributing binaries.
