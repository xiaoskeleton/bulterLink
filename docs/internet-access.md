# 家庭互联网接入

家庭接入终端通过 EasyTier 提供地址。外出的设备提交家庭终端申请，家里从「设备 → 家庭终端」核对申请并审批。通过后，同一浏览器保留该终端身份。在终端详情使用「移除终端」可立即停止访问。

互联网终端使用远程设备页，按需查询家居设备、截图和录像。它们不参与家庭选主、执行租约、外部采集分配或数据全量同步。网关优先由已配置的主设备运行。

## 桌面发行包

Windows 和 macOS 在打包阶段运行 `node tools/prepare-easytier.mjs`。脚本校验固定版本的官方发行包，并将核心程序放在桌面发行目录的 `desktop/vendor/easytier` 下。分发时将该目录随桌面程序一起打包。普通启动和开启连接均使用发行包内的核心程序，无需另装 EasyTier 桌面应用。

在「系统设置 → 互联网接入」输入共享节点地址、网络名称、网络密钥、本机虚拟 IPv4 和端口。配置文件由程序生成，保存在各终端自己的数据目录。共享节点地址和密钥仅保存在本机，不进入仓库和家庭同步数据。

开关和连接参数由页面底部的「保存配置」一次提交。网络名称和密钥用于加入同一个 EasyTier 虚拟网络。密钥默认隐藏，可在本机设置中查看。终端通过家庭审批后才能访问家庭服务。

EasyTier 隧道使用 no-TUN 和加密模式，只暴露配置的服务端口。开关默认关闭。

## 移动端范围

Android 和 iPhone 的家庭终端页可以处理同步来的互联网终端申请与移除。「互联网接入」使用独立的 App 内页面。用户填写家庭接入地址、共享节点、虚拟网络名称和密钥。EasyTier 根据已在线节点自动分配手机的虚拟 IPv4。

移动端的内置接入范围仅限管家 App。由 App 内的 EasyTier 用户态转发连接家庭接口和播放器，只监听应用使用的本机入口，不配置系统 VPN、默认路由或其他应用的流量。

移动端使用 EasyTier v2.6.4 官方 FFI。Android 用 NDK 和 Rust 编译 `easytier-ffi`，例如 `cargo ndk -t arm64-v8a build --locked -p easytier-ffi --release`。设置 `ANDROID_NDK_HOME` 后运行 `node tools/stage-easytier-mobile.mjs android <源码目录> <Cargo target 目录> <ABI>`，脚本会编译 JNI 适配层，并把两个库放到 APK 构建目录。iPhone 用支持 iOS 目标的 Rust 和 Xcode 编译 `cargo rustc --locked -p easytier-ffi --target aarch64-apple-ios --release --lib --crate-type staticlib`，运行同一脚本的 `ios` 模式后，在真机版构建中带上 `-xcconfig vendor/easytier/EmbeddedEasyTier.xcconfig`。未编入原生库的开发包会显示内核缺失状态。
