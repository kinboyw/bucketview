# 连接模型与旧格式适配检查

在仓库根目录执行：

```powershell
pnpm run verify:storage-connections
pnpm run verify:storage-connections -- --report docs/specs/storage-workbench/validation/2026-11-11-storage-connections.json
```

工具对模型和适配器执行严格类型检查，再运行 27 项纯函数合同检查。
测试使用固定哨兵字符串，不读取用户配置、分享链接、系统凭据或真实存储。
默认只输出结果。指定 --report 时，仅写入通过报告、源码摘要和证据边界。

## 实现边界

- src/common/storage-connection.ts 提供当前 S3 的无秘密配置模型、运行时字段检查、不可变快照和位置范围判断。
- electron/common/storage-workbench/legacy-connection.ts 提供显式旧格式适配。它不调用 safeStorage，不保存凭据，不生成分享链接，不写入配置。
- 适配调用者必须先通过可信凭据服务取得与连接绑定的 credentialRef，再传入连接、范围和凭据修订。
- 缺少引用、连接不匹配、生命周期不匹配或配置存在歧义时，适配器返回 review-required，不返回可用连接。
- adapted 只表示格式转换成功，不表示真实凭据已验证、迁移已落库、后端可达或节点具备读写权限。
- isS3LocationAllowed 只判断应用范围，不检查 IAM、节点可达性、配置启用状态或操作授权。可信服务仍须执行这些检查。

## 关键兼容条件

1. 旧 bucket / pathPrefix 迁为范围限制，不降级为纯默认目录。
2. 原始对象键不执行本地路径规范化，不解码百分号，不合并重复斜杠。
3. 旧 changeConfig 会删除前缀首尾斜杠，显式浏览上下文则保留原值。此类旧配置返回 LEGACY_PREFIX_REQUIRES_REVIEW，不猜测有效位置。
4. readonly 只迁为配置锁定，不产生数据权限声明。
5. temporary 要求仅会话凭据引用，不可转为持久引用。
6. 仅白名单公开字段进入新模型。旧 accessKeyId、accessKeySecret、分享材料和浏览状态均不复制。

实际备份、批量迁移、失败恢复、SecretBroker、节点绑定、已有 rclone remote 来源和可信 IPC 接线仍需后续实现。
