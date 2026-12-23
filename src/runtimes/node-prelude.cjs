'use strict'
// Node 的权限模型不管这几个接口：它们能向同一用户的其他进程发信号或改优先级。在用户代码之前移除。
for (const name of ['kill', '_kill', '_debugProcess', '_debugEnd']) delete process[name]
const denied = () => { throw Object.assign(new Error('Not available in the sandbox.'), { code: 'ERR_ACCESS_DENIED' }) }
require('node:os').setPriority = denied
require('node:module').syncBuiltinESMExports()
