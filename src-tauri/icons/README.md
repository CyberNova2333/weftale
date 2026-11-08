# Weftale 应用图标

本目录使用 Weftale（织叙）的原创生成标识。原图在
[`public/brand/weftale.png`](../../public/brand/weftale.png)，生成说明与色彩记录见
[`public/brand/README.md`](../../public/brand/README.md)。原图与派生图标均按仓库 AGPLv3 许可提供。

使用项目已安装的 Tauri CLI 生成桌面、Android、iOS 各尺寸：

```powershell
pnpm exec tauri -- icon public/brand/weftale.png --output <临时图标目录> --fit contain
```

先检查临时产物，再将文件同步至本目录；其中 `android/` 的内容另同步至
`src-tauri/gen/android/app/src/main/res/`。保留工程中的其他资源和本说明。
必须显式指定输出目录：省略时，CLI 会同时写入检测到的移动工程。

`ios/` 仅为图标资源；生成这些 PNG 不代表已完成 iOS 工程构建或设备验证。
