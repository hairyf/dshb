import antfu from '@antfu/eslint-config'

export default antfu({
  type: 'app',
  typescript: true,
  ignores: [
    'dist/**',
    'node_modules/**',
    '.temp/**',
    // 生成物：由 scripts/builtins.gen.ts 写入
    'preload/generated/**',
  ],
}, {
  // 这个包是「运行期补丁层 + 打包脚本」：注入的补丁代码沿用上游缩进（制表符），
  // 入口与 preload 需要顶层 await，toString 补丁本身就是改原型。
  // 这些规则在这里不适用，逐条关掉而不是到处写 eslint-disable。
  files: [
    'index.ts',
    'preload/**/*.ts',
    'scripts/**/*.ts',
    'dsh.bin.d.ts',
  ],
  rules: {
    'style/no-tabs': 'off',
    'node/prefer-global/process': 'off',
    'antfu/no-top-level-await': 'off',
    'no-extend-native': 'off',
    'vars-on-top': 'off',
    'ts/no-use-before-define': 'off',
  },
})
