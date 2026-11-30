import { defineConfig } from 'bumpp'

export default defineConfig({
  commit: 'chore: release v%s',
  tag: 'v%s',
  push: true,
  // 主包与 6 个平台包必须同版本：主包的 optionalDependencies 用 workspace:*，
  // 发布时 npm 会替换成主包版本号，平台包版本对不上就装不到。
  files: [
    'package.json',
    'packages/*/package.json',
  ],
})
