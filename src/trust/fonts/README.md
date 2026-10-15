# 安全关键 UI 的内置字体

设计文稿 SUI1 要求安全关键界面（发布者名与指纹、权限清单、签名冲突与篡改警告、清理提示）只用框架内置字体，
不受任何资源包影响。开发者 2026-10-15 裁定正文用思源黑体 SC（附录 D Q28），2026-10-16 裁定指纹与哈希用
Source Code Pro（Q28 修订）。信任页只从这里取字体。

| 文件 | 来源 | sha256 |
| --- | --- | --- |
| `SourceHanSansSC-Regular.otf` | Source Han Sans 2.005R 发布包 `09_SourceHanSansSC.zip` 内 `OTF/SimplifiedChinese/` | `f1d8611151880c6c336aabeac4640ef434fa13cbfbf1ffe82d0a71b2a5637256` |
| `SourceHanSansSC-Bold.otf` | 同上 | `df2b90f5bcc6d01dfc964cec5f6d535d6b6aebd26ed7fd79a9c1b3f2112fcb6b` |
| `LICENSE.OFL.txt` | 同一发布包的 `LICENSE.txt`（SIL Open Font License 1.1） | `fcac737e761ec63dbfbdce11030a1780161920d80315edba9c8beff1c2bac5a2` |
| `SourceCodePro-Regular.otf` | Source Code Pro 2.042R-u/1.062R-i 发布包 `OTF-source-code-pro-2.042R-u_1.062R-i.zip` 内 `OTF/` | `9f9664e2edf6f045c11e774f9bd0be6993971f2544a39061a5ce478b96b051f8` |
| `SourceCodePro-Medium.otf` | 同上 | `d6d11eb2088ce200b59f0fb620dba4f54c153b99fd2985c9708b0aa7037a1945` |
| `LICENSE.SourceCodePro.txt` | 同一发布标签下仓库的 `LICENSE.md`（SIL Open Font License 1.1；换行按本仓库规则统一为 LF，文字未改） | `0b2c3168605cb4f3ba54cf3cf2003f67ff894c66484c75702007f23eda92c353` |

思源黑体发布包取自 https://github.com/adobe-fonts/source-han-sans/releases/tag/2.005R ，
整包 sha256 `ef7364f7ac2564be1ae9c1d74276de2653fe38b73449070398c4fc0b7e032ff1`。
Source Code Pro 发布包取自 https://github.com/adobe-fonts/source-code-pro/releases/tag/2.042R-u%2F1.062R-i%2F1.026R-vf ，
整包 sha256 `754a2e3ebb945ae905d720ac5896b3b34acc9546dd6551ef9536869788629dae`。

两款字体均以 SIL Open Font License 1.1 授权，随本仓库与产物一并分发时须附上各自的授权文件；
「Source」为 Adobe 的保留字体名，若修改字体文件须改名。本仓库不修改字体文件。
