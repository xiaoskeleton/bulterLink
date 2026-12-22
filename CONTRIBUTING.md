# 贡献 ButlerLink

可以通过 Issue 反馈问题，也欢迎提交 Pull Request。先说清遇到的问题、影响的终端和预期行为。反馈时附上 App 版本、使用的平台及脱敏后的复现步骤。

## 本地开发

在仓库根目录用 Node.js 24+ 启动独立桌面环境，默认只接受本机连接。

```sh
node desktop/src/server.mjs --isolated --no-models --ui-port 18901 --mesh-port 18891
npm --prefix desktop test
```

两条命令分别在不同终端运行。媒体测试需要 FFmpeg，以及安装了 Pillow 等相应依赖的 `desktop/.venv`。Android 与 iPhone 的构建入口见安装文档。[四端安装和构建](README.md#安装) · [桌面依赖](README.en.md#development)

## 提交改动

- 通用业务和协议规则放在 `app/src/main/assets/core`。平台适配处理采集、系统权限、存储和前后台生命周期。
- 涉及共享规则时，检查 Windows、macOS、Android 和 iPhone 的入口。提交时说明已验证的平台、测试结果和仍待验证的项目。
- 使用独立家庭和模拟数据复现。提交前检查日志、截图和录屏，移除家庭邀请、API 密钥、签名文件和可识别的家庭记录。
- 变更配置入口、用户操作或公共接口时，同步更新对应指南。[项目约定](AGENTS.md) · [架构](docs/architecture.md) · [功能指南](docs/feature-guide/index.md)
