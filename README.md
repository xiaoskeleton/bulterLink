# ButlerLink

**ButlerLink** 可以把闲置手机、电脑和摄像头组织成一个开源 AI 家庭管家。你可以让它留意某个房间，在条件满足时主动提醒。也可以问宠物刚才去了哪里，或者让它从近日的生活事件里归纳家人的习惯。

[English](README.en.md) · [安装](#安装) · [功能指南](#功能指南) · [架构与实现](docs/architecture.md) · [反馈问题](https://github.com/xiaoskeleton/bulterLink/issues)

![家庭总控界面](docs/images/dashboard.png)

*家庭总控集中展示终端和设备。*

![找手机时展示位置标注](docs/images/locate-phone.png)

*找手机的标注示例。能确认当前画面时展示当前位置，只找到历史证据时显示拍摄时间。*

![疑似跌倒后的静止复查设置](docs/images/stillness-rule.png)

*疑似跌倒的复查任务设置。先关注目标是否持续少动，再根据后续画面决定是否提醒。*

只用一台终端就可以先试视频理解和监控任务。第二台终端加入后，再试跨设备预览、事件同步和跨机位接续。

## 安装

| 平台 | 启动方式 | 使用条件 |
| --- | --- | --- |
| Android | 从 Release 获取项目签名 APK。没有对应安装包时，可按下文从源码构建。 | 设备需允许安装 APK。使用对应功能时授予本应用的摄像头或麦克风权限。 |
| Windows | 安装 Node.js 24 或更新版本，在仓库根目录运行 `desktop/start.ps1`。 | 管理台默认在本机 18900 端口。采集、媒体处理和本地模型可按需配置依赖。 |
| macOS | 安装 Node.js 24 或更新版本，在仓库根目录运行 `./desktop/start-mac.sh`。 | 本机采集需要支持 AVFoundation 的 FFmpeg，并在系统设置里授权。 |
| iPhone | 在 Xcode 中打开 `apple/ButlerMesh.xcodeproj`，选择 ButlerMesh Scheme，在已签名真机上运行。 | 开启采集后需保持 App 在前台。模拟器可用于调试共享界面，真实摄像头验证需要真机。 |

```sh
git clone https://github.com/xiaoskeleton/bulterLink.git
cd bulterLink
```

Windows PowerShell：

```powershell
.\desktop\start.ps1
```

macOS：

```sh
./desktop/start-mac.sh
```

两个桌面启动脚本默认打开本机管理台。也可以手动访问 [桌面管理台](http://127.0.0.1:18900/)。从源码接入小米摄像头时，先[构建取流内核](native/xiaomi-camera/README.md)，再到「设备接入 → 米家」选择接入画面。

运行桌面开发环境时，可用独立数据目录启动：

```sh
node desktop/src/server.mjs --isolated --no-models --ui-port 18901 --mesh-port 18891
```

Android 源码构建使用 JDK 17、Gradle 8.9、Android SDK 34。配置本机 SDK，并按 `app/build.gradle` 提供所需的 AAR 和 JAR，再运行：

```sh
gradle :app:assembleDebug
```

APK 默认产出在 `app/build/outputs/apk/debug/`。正式更新需要与已安装版本匹配的签名。仓库里的 `build.ps1` 依赖开发机的本地工具链路径，复用时请先调整路径。[GitHub Releases](https://github.com/xiaoskeleton/bulterLink/releases) · [Android 构建配置](app/build.gradle)

## 第一次配置

1. **建一个家庭。** 首次引导依次设置家庭、终端和助手名称，配置模型，最后可选接入家电并设置房间。界面语言可在 **系统 → 设置 → 界面语言** 调整。

2. **配置模型。** 快速接入可为千问、小米 MiMo 或 DeepSeek 填 API Key，首次引导会按能力生成路线。千问和 MiMo 可为视觉和语音提供模型，DeepSeek 用于文字处理；也可通过高级接入指定地址、模型和节点，或者稍后在 **系统 → 模型资源 / 信息流** 配置。iPhone 配合已入网的桌面或 Android 终端处理任务和视频。

3. **打开摄像头。** 在 **设备 → 家庭终端** 打开当前终端的摄像头，授予系统权限，先确认实时画面正常。

4. **验证视频理解。** 在镜头前做一个清楚的动作，例如拿起并放下一只杯子。打开 **监控 → 视频理解**，按机位找到对应的分析结果。静止画面通常会被本地筛选跳过。

5. **试一次提醒。** 打开 **监控 → 监控任务**，把范围设为这个机位。设一个容易复现的条件，例如「有人把杯子放到桌上」，动作选择播报，并确保至少有一台终端已经配置可用的语音合成。条件匹配时，确认终端确实播报并留有对应记录。

## 加入第二台终端

1. 两台设备先连到能互通的局域网。第二台设备打开引导，选择加入已有家庭并发起申请。也可以使用当前家庭终端页面提供的家庭码。

2. 在已入网终端打开 **设备 → 家庭终端**，核对加入申请并批准。给第二台终端设置名称和房间。

3. 在第二台终端开启摄像头，确认第一台的终端列表能看到它，并能打开它的实时画面。

4. 在第二台的机位前做一个清楚的动作。等事件同步后，在第一台打开 **记录 → 生活事件** 或按对应机位看 **监控 → 视频理解**，确认能查到来自第二台的数据。

5. 要验证跨机位关联，可以让同一个人或宠物依次经过两个机位，在生活事件页切换为「跨房间观察」，检查时间线是否留下两个房间的证据。画面不足时，两个片段可能保留为独立观察。

## 互联网接入

1. 在家庭侧选一台能持续在线的终端。打开 **系统 → 设置 → 互联网接入**。如果从源码构建并提示缺少 EasyTier 内核，按远程接入文档准备桌面或移动端组件。
2. 准备可用的 EasyTier 共享节点。可以自行部署，也可以到 EasyTier 官方文档或社区寻找适合你所在地的公开节点。填写你自己的共享节点、虚拟网络名称和密钥，再开启互联网接入并保存。公开节点的可用性和中继表现由节点和网络条件决定。
3. 在外出的终端打开互联网接入，填家庭接入地址及相同的 EasyTier 网络配置。按提示向家里发起加入申请，由已入网终端在 **设备 → 家庭终端** 批准。
4. 暂时断开外出终端的家庭 Wi‑Fi，验证能在移动网络下读取设备状态或打开一段预览。移动端仅转发 ButlerLink 的家庭访问流量。

[ButlerLink 互联网接入手册](docs/internet-access.md) · [EasyTier 官方文档](https://easytier.cn/) · [EasyTier 社区](https://github.com/EasyTier/EasyTier/discussions)

## 功能指南

[查看完整功能指南](docs/feature-guide/index.md)。按你想完成的任务选择一篇，每篇包含配置入口、测试方法和使用要点。

| 指南 | 可以先试 |
| --- | --- |
| [家庭、终端与远程访问](docs/feature-guide/family-and-terminals.md) | 加入第二台终端，从电脑打开手机画面 |
| [总控、房间和设备接入](docs/feature-guide/dashboard-and-devices.md) | 接入净化器，验证开关和 PM2.5 读数 |
| [摄像头、视频理解和监控任务](docs/feature-guide/cameras-and-monitoring.md) | 给指定机位建一条只播报的监控任务 |
| [家人、物品和家庭记忆](docs/feature-guide/household-memory.md) | 补一张清楚的成员照片，回查一次生活事件 |
| [对话、闹钟和提醒](docs/feature-guide/conversation-and-reminders.md) | 先用文字测试，再用语音设一分钟提醒 |
| [模型、用量和 Agent](docs/feature-guide/models-and-agents.md) | 给视频节点配一个模型并检查用量 |
| [待机、夜间模式和更新](docs/feature-guide/standby-and-updates.md) | 设置夜间黑屏和一条音频停用规则 |

## 模型和录像

可按节点配置本机、局域网其他终端或云端模型。模型权重按上游条款单独下载。选择云模型时，请考虑会送给服务商的片段、音轨或上下文，以及相应计费。初次试用可只开一个机位，先观察调用频率，再调整画面变化灵敏度和节点限额。

原始录像默认留在录制端，按存储和保留规则滚动清理。家庭事件在其他终端同步后仍可以查到。播放原片需要录制端可用且片段仍在保留范围内。[本地模型目录](app/src/main/assets/local-models.json)

## 常见问题

- **能看到画面，但没有分析记录。** 先确认视频理解节点有可用模型，再在机位前制造一次清楚的变化。查看错误日志，区分模型调用失败和画面被筛选跳过。

- **第二台发现不了家庭。** 确认设备位于可互通的局域网，检查手机本地网络权限和路由器访客网络隔离。已有家庭可以重新查看邀请信息。

- **事件查得到，录像打不开。** 先看录像所在终端是否在线，再看该时段的原片是否还在。能显示事件摘要或截图时，可先用它们核对。

- **设备很多，模型调用太频繁。** 从一个机位验证开始。检查是不是电视、窗户或持续活动反复触发，在终端高级设置中调整该机位的变化灵敏度，按需设置节点限额。

## 架构与开发

[架构与实现](docs/architecture.md) · [组网与同步](docs/mesh-and-sync.md) · [视频理解和主动关注](docs/video-understanding.md) · [家庭事件与记忆](docs/household-memory.md) · [语音与任务处理](docs/voice-and-agents.md) · [模型路由与运维](docs/model-runtime.md)

```mermaid
flowchart TD
  A[语音与视频终端] --> B[局域网发现与同步]
  A --> C[视频本地筛选]
  C --> D[视频理解与事件更新]
  D --> B
  D --> E[归档与实体档案]
  E --> B
  B --> F[任务处理按需查询]
  A --> G[原始录像留在采集端]
  G -->|按需读取| F
```

| 目录 | 内容 |
| --- | --- |
| `app/src/main/assets` | 跨端控制界面、共享规则、模型提示词和工具规范 |
| `app/src/main/java` | Android 原生运行时、采集和组网适配 |
| `apple` | iPhone 原生应用和平台适配 |
| `desktop/src`、`desktop/web` | Windows 和 macOS 桌面运行时及网页控制台 |
| `desktop/tests` | 组网、视频、归档和模型限额等回归测试 |

在仓库根目录用 Node.js 24+ 运行测试。媒体有关测试需要 FFmpeg。部分 Python 媒体测试需要在 `desktop/.venv` 安装对应依赖。

```sh
npm --prefix desktop test
```

反馈问题时带上平台、App 版本、模型、复现步骤，以及脱敏后的错误详情。开发和测试请用独立家庭数据和测试凭据。[Agent 网关](docs/agent-gateway-v1.md) · [远程访问](docs/internet-access.md) · [设备接入与控件](docs/device-controls.md)

项目代码采用 Apache License 2.0。模型和第三方素材分别遵循各自的条款。[许可证](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md)
