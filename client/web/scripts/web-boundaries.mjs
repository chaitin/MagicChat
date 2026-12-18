import path from 'node:path'
import { fileURLToPath } from 'node:url'

const src = fileURLToPath(new URL('../src/', import.meta.url))
const local = (file) => path.relative(src, file).split(path.sep).join('/')
const legacyMessage =
  /\/api\/client\/conversations\/[^/]+\/(?:read|messages(?:\/(?:files|images|videos|voices|forward|(?:choices|reactions)\/query|[^/]+\/(?:revoke|reactions|choice-response)))?)\/?(?:[?#]|$)/

export default {
  create(context) {
    const from = local(context.filename)
    function checkImport({ source }) {
      const name = source?.value
      if (typeof name !== 'string') return
      const target = name.startsWith('@/')
        ? local(path.resolve(src, name.slice(2)))
        : name.startsWith('.')
          ? local(path.resolve(path.dirname(context.filename), name))
          : name
      const layer = target.split('/')[0]
      const report = (message) => context.report({ node: source, message })
      if (layer === 'test' || /[.]test(?:[.]|$)/.test(target)) {
        report('生产代码不能引用测试模块。')
      } else if (
        from.startsWith('components/ui/') &&
        ['sdk', '@sdk', 'features', 'app', 'pages'].includes(layer)
      ) {
        report('基础 UI 只负责展示，业务数据由调用方提供。')
      } else if (
        /^(sdk|lib)\//.test(from) &&
        ['components', 'pages', 'app'].includes(layer)
      ) {
        report('SDK 适配与数据层不能依赖组件、页面或应用装配。')
      }
    }

    function checkRoute(node) {
      // 将动态会话 ID 视为路径段，保留静态后缀以区分话题、回应等操作。
      const value =
        node.type === 'TemplateLiteral'
          ? node.quasis.map((part) => part.value.cooked).join(':id')
          : node.value
      if (typeof value === 'string' && legacyMessage.test(value)) {
        context.report({
          node,
          message: '消息写入、已读、互动快照和历史分页必须通过 SDK。',
        })
      }
    }
    return {
      ImportDeclaration: checkImport,
      ExportNamedDeclaration: checkImport,
      ExportAllDeclaration: checkImport,
      ImportExpression: checkImport,
      Literal: checkRoute,
      TemplateLiteral: checkRoute,
    }
  },
}
