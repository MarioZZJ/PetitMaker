# PetitMaker Windows 自用版

此分支基于 [Stry233/PetitMaker v2.3.622](https://github.com/Stry233/PetitMaker/tree/72de374d5780cd570ee7f1ae114aff2287ff2f9a)，沿用上游 [LICENSE](../LICENSE) 和 [NOTICE](../NOTICE)。
提供本机 Magpie 接入、设计记忆、外部智能体协作和局域网只读查看。
个人版关闭了应用自身的文字、网址和图片内容审核，保留地图规则校验、操作确认与模型服务方的限制。

## 安装

在 Windows 上准备 Git 和 Node.js 24，在仓库根目录用 PowerShell 执行以下命令。

```powershell
npm.cmd ci --no-audit --no-fund
$env:VITE_PETIT_PERSONAL = '1'
npm.cmd run build
node.exe node_modules/vite/bin/vite.js build --mode lan --outDir local-magpie/lan-dist
.\local-magpie\shortcuts.ps1
.\local-magpie\control.ps1 -Action Open
```

每次重新构建本机版时都需要设置 `VITE_PETIT_PERSONAL=1`，也可将这一行放入仓库根目录的 `.env.local`。
快捷方式脚本会从上游的图标生成 Windows 图标，并在桌面放置打开、停止、设计文件夹和局域网入口。
移动仓库后请重建快捷方式，已有设计目录的 `edit.mjs` 引用也要指向新位置。

## 本机使用

在 [本机编辑器](http://127.0.0.1:47853/) 中打开智能体面板。
本机桥接服务读取 `http://127.0.0.1:3425/v1` 的模型列表，并转发聊天请求。
它依赖 Magpie 允许本机回环调用。
Astra、Qwen 和 DeepSeek 的可选路由见 [server.mjs](./server.mjs)，只显示网关当前提供的型号。

在「工作区」中点击「同步地图和会话」，当前设计会绑定到 `%USERPROFILE%\Documents\PetitMaker\designs\<设计编号>`。
之后会自动同步编辑和已结束的任务。
从这个目录打开 Codex 等智能体，让它读取 `AGENTS.md`、`SESSION.md` 和 `map.json`，用 `node edit.mjs info` 查看地图，用 `node edit.mjs tools` 查看可用工具。
执行 `node edit.mjs run actions.json` 时，写入操作在地图副本上生成 `proposal.json`。
回到工作区点击「刷新」和「应用提案」，核对改动后确认。
工坊将旧地图备份到 `previous.json`，载入新地图时重置撤销历史。

「记忆」中可修改当前设计与全局偏好。
使用本机 Magpie 时，模型会收到这两份记忆、外部交接说明和最近采纳的变更摘要。
备份或迁移时应保留整个 `%USERPROFILE%\Documents\PetitMaker` 数据目录。
浏览器自动存档另存于浏览器，重要地图也可导出为 JSON。

## 局域网查看

双击「谷地工坊 - 局域网」，或运行 `.\local-magpie\control.ps1 -Action Pair`。
电脑端 [配对页](http://127.0.0.1:47855/lan) 提供二维码和六位配对码。
局域网服务在一张私网网卡的 47854 端口提供 HTTP 访问，仅接受同一 /24 子网的请求。
若有多个符合条件的接口，启动前将 `PETIT_LAN_IP` 设置为要使用的本机网卡地址。
请只在可信局域网内使用。

已配对的设备可以浏览已同步的地图和可见标注，页面每 10 秒检查一次更新。
「打开工坊」使用访问设备自己的浏览器存档。
在配对页点击「停止共享」或运行 `.\local-magpie\control.ps1 -Action Unshare` 可单独关闭共享。
桌面「谷地工坊 - 停止」会关闭本机编辑器服务及局域网共享。
