# 网页包更新

共用界面源码保存在 `app/src/main/assets/`。桌面界面附加源码保存在 `desktop/web/`。项目仍从这些源码启动，手机构建仍会将共用界面作为内置初始网页。

在仓库根目录生成可以独立导入的网页包。每次发布使用新的版本号。

```powershell
node desktop/package-presentation.mjs web-20261121-1 E:/software/codex/exports/butler-web-20261121-1.json
```

在目标终端打开「设置 → 网页更新」，选择并应用信任的 JSON 文件。网页包只在目标终端生效，保存在本机，重启或离线后仍可打开。使用「恢复内置网页」可重新选择随应用提供的界面。桌面也可直接访问本机 `/presentation-recovery` 恢复内置界面。

网页包可以修改共用 HTML、CSS 和 JavaScript，以及桌面专用的样式和界面脚本。原生服务、权限、桥接适配器、模型提示词和家庭资料继续由程序和数据库管理。新增原生接口需要先更新应用，再发布使用该接口的网页包。
