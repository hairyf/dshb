import { defineConfig } from 'bumpp'

export default defineConfig({
  commit: 'chore: release v%s',
  tag: 'v%s',
  push: true,
  // 只改 package.json；其他文件不参与版本号。
  files: ['package.json'],
})
