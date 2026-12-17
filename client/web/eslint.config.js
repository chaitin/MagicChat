import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'
import boundaries from './scripts/web-boundaries.mjs'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.*', 'src/test/**'],
    plugins: { web: { rules: { boundaries } } },
    rules: { 'web/boundaries': 'error' },
  },
  {
    files: ['src/{app,components,features,hooks,pages}/**/*.{ts,tsx}', 'src/App.tsx'],
    ignores: ['**/*.test.*', 'src/components/client-download-dialog.tsx'],
    rules: {
      'no-restricted-syntax': ['error', {
        selector: 'CallExpression[callee.name="fetch"], CallExpression[callee.property.name="fetch"], NewExpression[callee.name=/^(WebSocket|XMLHttpRequest)$/]',
        message: '界面不直接建立网络连接。聊天使用 SDK，独立业务使用专用模块。',
      }],
      'no-restricted-imports': ['error', {
        paths: [{ name: '@/lib/client-data-api', importNames: ['readTemporaryFileURLs'], message: '聊天附件使用 SDK。' },
          { name: '@/lib/app-info', importNames: ['getClientInfo'], message: '通过 SDK 获取服务器信息。' }],
      }],
    },
  },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: globals.browser,
    },
  },
])
