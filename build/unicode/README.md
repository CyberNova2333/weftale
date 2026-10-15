# Unicode 数据

- `confusables-18.0.0.txt`：Unicode 官方 UTS #39 同形字数据（Version 18.0.0，2026-08-06），
  取自 https://www.unicode.org/Public/18.0.0/security/confusables.txt ，
  sha256 `6ed3ee967c9dfdf6677d563c9985182fbc50a2efb7d6059cd57b2e2ce18f5b92`（`build/unicode-plugin.ts` 构建时核对）。
- `LICENSE.unicode.txt`：上述数据的许可证（Unicode License v3），随数据一并分发。
- `script-codes.json`：由 `gen-script-codes.mjs` 从 JS 引擎穷举出的 ISO 15924 脚本代码，
  供混合脚本检测使用；升级引擎或 Unicode 版本后重新生成。

© 1991-2026 Unicode, Inc. Unicode 与 Unicode 标志是 Unicode, Inc. 在美国及其他国家的注册商标。
