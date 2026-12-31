# 后续协议路线与支持基准

版本：0.5。日期：2026-11-08。状态：候选协议与固定版本基准不变，当前仍优先交付 S3。

## 1. 范围与顺序

当前只实施 S3 与上传下载所需 local 端点。后续优先考虑 SMB/Samba、NFS、FTP、SFTP、WebDAV。该列表是候选优先范围，不表示全部进入下一次发布。具体顺序按固定 rclone 版本的能力、用户场景与真实环境验收结果确定。

协议支持以项目固定 rclone 版本为基准，不以其他产品的功能列表或最新版网站的概述作为交付保证。当前基准为 v1.74.1。升级引擎必须重新核对注册后端、选项、正确性、安全与性能合同。

不自行维护第二套 FTP、SFTP、SMB 或 WebDAV 传输执行器。确有缺口时先评估 rclone 配置、后端限制与受控升级。额外 SDK 或独立协议实现必须另行评审。

## 2. 固定版本核对结果

本轮使用仓库二进制执行 config providers，并核对固定版本官方文档。注册结果只证明后端存在，不表示 BucketView 已实现连接界面或通过真实服务器验收。

| 候选 | v1.74.1 基准 | 拟议接入 | 必须单独验证的边界 |
| --- | --- | --- | --- |
| SMB/Samba | 注册 smb 后端 | 原生 smb 优先；OS 挂载或 UNC 作为显式独立模式 | share/账号/域、协商版本、签名与加密、锁、名称编码、权限与断线 |
| NFS | 未注册原生 nfs 后端 | 可信执行节点已挂载 export，通过 local 访问 | 挂载身份、卸载竞态、stale handle、uid/gid 映射、只读与节点路径保护 |
| FTP | 注册 ftp 后端 | ftp；FTPS 是其 TLS 配置，不是 SFTP | 明文风险、显式/隐式 TLS、证书、数据连接与被动模式、时间与重命名语义 |
| SFTP | 注册 sftp 后端 | SSH/SFTP，密码或受控密钥/agent | 主机密钥验证、执行节点密钥路径、家目录/绝对路径、chroot、shell 权限与哈希代价 |
| WebDAV | 注册 webdav 后端 | webdav，按实际服务选择 vendor | HTTPS 与认证、路径编码、PROPFIND/分页边界、锁/ETag、重命名与上传限制 |

NFS 不是本轮直接编写原生协议客户端的理由。如果未来固定版本新增原生 NFS，必须先做能力评审，不能仅根据注册名称自动切换接入方式。

## 3. 安全与正确性合同

1. 所有秘密只在可信进程编译提交。rclone obscure 不是加密存储方案。
2. FTP 明文连接必须显式提示并批准。FTPS 默认验证证书，不得在失败后静默转明文。
3. SFTP 必须启用可验证的主机密钥策略。rclone 的可选 known_hosts_file 未配置不等于已经验证身份。
4. SFTP 默认采用 shell_type=none 的最小权限方案。需要远端 shell 计算哈希时单独批准，并明确性能和执行权限。
5. WebDAV 默认使用受保护 HTTPS。第三方 vendor 的扩展能力必须按实际部署验证，不能统一宣称完整支持。
6. SMB 的账号认证不等于会话必定加密。必须记录实际安全策略。
7. NFS 只能在节点挂载来源与执行路径保护通过后写入。仅检查目录存在或周期轮询不足以证明安全。
8. 列举、哈希、校验、续传与服务端复制必须按后端组合声明。不把一个后端的结果推广到其他后端。

## 4. 启用门禁

后续 WP-16 每次只开放已批准的协议子集。每个子集必须提供连接、浏览、预演、复制、取消、重试、结果、审计、凭据清理与性能证据。需要的原生挂载和系统权限必须明确。

关联：REQ-032、REQ-049；MOD-02、MOD-03、MOD-04、MOD-05；DS-02、DS-05、DS-08；WP-16；AT-032、AT-061 至 AT-064、AT-066、AT-067、AT-068。AT-065 是当前 S3 规格校验用例，不属于后置协议验收。

当前 S3 G3 发布不依赖上述协议子集。保留编号及门禁，不提前建设未使用的提供商插件框架。

## 5. 固定版本依据

- [SMB](https://github.com/rclone/rclone/blob/v1.74.1/docs/content/smb.md)
- [local](https://github.com/rclone/rclone/blob/v1.74.1/docs/content/local.md)
- [FTP](https://github.com/rclone/rclone/blob/v1.74.1/docs/content/ftp.md)
- [SFTP](https://github.com/rclone/rclone/blob/v1.74.1/docs/content/sftp.md)
- [WebDAV](https://github.com/rclone/rclone/blob/v1.74.1/docs/content/webdav.md)

以上为引擎注册与文档证据。真实协议服务器验收尚未执行。
