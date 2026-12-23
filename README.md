# 代码沙箱

让智能体在隔离的环境里运行 Python 和 Node.js 代码。它是一个标准的 stdio MCP 服务端，也是一个 DesireCore 插件，没有第三方依赖。

## 能做什么

只有一个工具 `run_code`，参数是 `runtime`、`code`、`sandbox` 和 `timeout_seconds`。工具说明里只列当前可用的运行环境。

| 运行环境 | 实现 | 什么时候可用 |
| --- | --- | --- |
| `node` | 当前 Node.js 的权限模型 | Node.js 25 或更新版本 |
| `python` | [Monty](https://github.com/pydantic/monty) 解释器，Python 3 的子集 | 下载运行环境之后 |

每个沙箱有自己的目录 `<工作目录>/.desirecore/sandboxes/<名称>/`。代码可以在里面自由读写，文件保留到下次运行，Python 和 Node.js 共用。要处理项目里的文件，先把它复制进沙箱目录。

## 隔离到什么程度

代码看不到沙箱目录以外的文件和宿主的环境变量，不能联网，不能启动或影响其他程序。运行时间、内存和输出都有上限。

- **Python** 由解释器本身隔离，只挂载沙箱目录。
- **Node.js** 靠 Node 的权限模型限制。Node 官方说明它不防恶意代码，所以这里防的是误操作，不要用它运行来历不明的代码。`node:sqlite` 会绕过权限检查，已经关闭。权限模型会跟随符号链接，所以沙箱里有指向外部的链接时拒绝运行。

## 单独使用

任何支持 stdio 的 MCP 客户端都可以使用：

```json
{
  "command": "node",
  "args": ["/path/to/code-sandbox-plugin/src/server.mjs", "--workdir", "/path/to/project"],
  "env": { "CODE_SANDBOX_MONTY_ARCHIVE": "/path/to/monty.tar" }
}
```

`CODE_SANDBOX_MONTY_ARCHIVE` 可以省略，省略时没有 Python。`node scripts/fetch-runtime.mjs` 会下载并校验本平台的归档，然后输出它的路径。插件把归档解到它旁边的 `unpacked/` 目录。

在 DesireCore 10.0.226 或更新版本里不需要这些设置：宿主按 `runtime.json` 的 `assets` 下载归档，并在每次调用的 `_meta["com.desirecore/workdir"].cwd` 里传入会话的工作目录。

## 开发

```sh
npm ci
export CODE_SANDBOX_MONTY_ARCHIVE="$(node scripts/fetch-runtime.mjs)"
npm test
npm run manifest   # 改了 runtime.json、tools.json 或版本号之后
npm run release    # 生成 dist/code-sandbox-<版本>.zip
```

没有设置 `CODE_SANDBOX_MONTY_ARCHIVE` 时，Python 的测试会跳过。归档来自 [desirecore/monty-builds](https://github.com/desirecore/monty-builds)。

## 许可

[MIT](LICENSE)。按需下载的 Monty 解释器由 Pydantic 发布，同样采用 MIT 许可。
