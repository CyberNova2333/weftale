# 安全关键 UI 的内置字体

设计文稿 SUI1 要求安全关键界面（发布者名与指纹、权限清单、签名冲突与篡改警告、清理提示）只用框架内置字体，
不受任何资源包影响；开发者 2026-10-15 裁定为思源黑体 SC（附录 D Q28）。信任页只从这里取字体。

| 文件 | 来源 | sha256 |
| --- | --- | --- |
| `SourceHanSansSC-Regular.otf` | Source Han Sans 2.005R 发布包 `09_SourceHanSansSC.zip` 内 `OTF/SimplifiedChinese/` | `f1d8611151880c6c336aabeac4640ef434fa13cbfbf1ffe82d0a71b2a5637256` |
| `SourceHanSansSC-Bold.otf` | 同上 | `df2b90f5bcc6d01dfc964cec5f6d535d6b6aebd26ed7fd79a9c1b3f2112fcb6b` |
| `LICENSE.OFL.txt` | 同一发布包的 `LICENSE.txt`（SIL Open Font License 1.1） | `fcac737e761ec63dbfbdce11030a1780161920d80315edba9c8beff1c2bac5a2` |

发布包取自 https://github.com/adobe-fonts/source-han-sans/releases/tag/2.005R ，
整包 sha256 `ef7364f7ac2564be1ae9c1d74276de2653fe38b73449070398c4fc0b7e032ff1`。

字体以 SIL Open Font License 1.1 授权，随本仓库与产物一并分发时须附上 `LICENSE.OFL.txt`；
「Source」为 Adobe 的保留字体名，若修改字体文件须改名。本仓库不修改字体文件。
