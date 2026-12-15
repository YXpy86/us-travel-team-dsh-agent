#!/usr/bin/env node
// 命令行薄包装（项目根目录版）。skill 包内的 scripts/travel-team.mjs 指向 ./core/cli.mjs。
import { main } from './core/cli.mjs'

main(process.argv.slice(2)).then((code) => { process.exitCode = code }).catch((e) => {
  console.error(`运行失败：${e?.message || e}`)
  process.exitCode = 1
})
