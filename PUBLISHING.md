# 发布清单（维护者）

发布前确认：

1. **身份与归属**
   - `LICENSE` 的版权人当前是 `Session Doctor contributors`；如需写个人/公司名称，先改这里，并确认有权开源（公司代码需批准）。
   - `package.json` 的 `repository`、`homepage`、`bugs` 已指向 <https://github.com/whathegithub/DSH-SESSION-DOCTOR>；如果仓库改名，同步更新。
2. **显示名**
   - `locale/zh.json` 的 `meta.title` 固定为 `会话体检`；`locale/en.json` 为 `Session Doctor`。
   - 包名 `dsh-plugin-session-doctor` 与 npm 上已有的日志修复插件 `dsh-session-doctor` 不同；两者显示名相同，README 末尾已注明区别。
3. **兼容性**
   - `engines.dsh` 为 `>=0.2.1-rc.2 <0.3.0`。如果在新版本 DSH 上验证过，再放宽范围；否则保持保守。
   - 每次发布前在干净 profile（或另一台机器）里用「添加插件 → 包名」实际安装一次，确认包名解析、兼容性检查和启用都通过。
4. **内容卫生**
   - 本目录是公开副本；不要把内部案例报告、带内部路径/会话 ID 的截图、`.work/` 目录带进来。
   - 运行 `npm pack --dry-run` 检查实际发布内容；当前只包含运行时文件、locale、icon、README、LICENSE、cordis.patch.yml、package.json。
5. **发布**
   ```text
   npm login
   npm test
   npm publish --access public
   ```
   发布后确认：
   ```text
   npm view dsh-plugin-session-doctor version dist.tarball
   ```
   在 DSH 的 **Plugins → 添加插件** 输入 `dsh-plugin-session-doctor`，安装并启用；重复安装/卸载验证升级路径。
6. **仓库与展示**
   - 公开 GitHub 仓库已创建，源码推送到 `main` 后打 `v1.0.0` tag（`git tag v1.0.0 && git push origin v1.0.0`）。
   - 截图建议使用合成演示会话，不要使用内部真实会话。
7. **之后（可选）**
   - 社区插件市场/索引：按对应市场的格式 1 索引要求提交；需要自己或对方托管 HTTPS 索引。
   - 官方目录是官方维护的内置目录，没有自助上传入口；如希望被官方收录，需另行联系 DeepSeek 团队/按其仓库流程贡献。
