# 双源静态托管可行性实验

对应部署研究范围：Q83、TBD 16 与版本化离线资源。状态：测试中。本目录为独立、无实际信任权限的实验夹具，不是框架实现或生产配置；不读取实际信任数据，不使用生产凭据，不部署 Pages，不修改生产域名、发布权限或现有离线机制。

在允许本地浏览器测试的环境中执行：

```sh
python3 check_contract.py
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
python -m playwright install chromium firefox webkit
python browser_matrix.py --engine all --report browser-results.json
```

本实验使用四个独立回环 HTTP 服务，利用 localhost 的安全上下文资格验证 Worker、跨源边界和版本化导航。仅绑定回环，不改变 DNS、证书信任或浏览器安全策略。

三代模拟 Worker：第一代保留 v1，第二代保留 v1/v2，第三代只保留 v2。退役版本的新导航拒绝，不宣称已加载文档被自动撤销。离线用例只检查已准备的信任页导航，不等于完整应用双源冷启动。

正式发布之前仍须验证 Chromium、Firefox、WebKit 的实际 CSP 执行、首次启动和拒绝路径、版本并存、完整框架的信任与离线契约、实际 HTTPS 部署。测试中 INCONCLUSIVE 不能当作通过。缺少执行报告也不能当作通过。

独立工作流只在本实验文件变化或手动触发时运行，三个浏览器互不取消；仅授予读取权限，不引用生产 Secrets，不执行站点部署。
