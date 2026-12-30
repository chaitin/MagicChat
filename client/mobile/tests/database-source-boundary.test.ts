import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import test from "node:test"

import ts from "typescript"

const sourceRoot = path.resolve(process.cwd(), "src")

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  const nested = await Promise.all(entries.map((entry) => {
    const target = path.join(directory, entry.name)
    if (entry.isDirectory()) return sourceFiles(target)
    return /\.[cm]?[jt]sx?$/.test(entry.name) ? [target] : []
  }))
  return nested.flat()
}

function staticString(node: ts.Expression): string | undefined {
  if (ts.isStringLiteralLike(node)) return node.text
  if (ts.isParenthesizedExpression(node)) return staticString(node.expression)
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = staticString(node.left)
    const right = staticString(node.right)
    return left === undefined || right === undefined ? undefined : left + right
  }
  if (ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  return undefined
}

function importedModules(file: string, source: string): string[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const modules: string[] = []
  const visit = (node: ts.Node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      modules.push(node.moduleSpecifier.text)
    } else if (ts.isCallExpression(node) && node.arguments.length === 1) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require"
      if (isDynamicImport || isRequire) {
        const moduleName = staticString(node.arguments[0])
        if (moduleName) modules.push(moduleName)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return modules
}

test("移动端不引入 Expo SQLite 或已退役的旧数据库服务", async () => {
  const violations: string[] = []
  for (const file of await sourceFiles(sourceRoot)) {
    const imports = importedModules(file, await readFile(file, "utf8"))
    for (const moduleName of imports) {
      if (moduleName === "expo-sqlite") violations.push(`${path.relative(sourceRoot, file)} -> ${moduleName}`)
      if (moduleName.includes("database-service")) {
        violations.push(`${path.relative(sourceRoot, file)} -> ${moduleName}`)
      }
    }
  }
  assert.deepEqual(violations, [])
})

test("feature stores do not own global database schema or versioning", async () => {
  const violations: string[] = []
  for (const file of await sourceFiles(path.join(sourceRoot, "features"))) {
      const source = await readFile(file, "utf8")
      if (/PRAGMA\s+user_version|CREATE\s+TABLE|\b(?:MESSAGE_CACHE_)?DATABASE_VERSION\b/i.test(source)) {
        violations.push(path.relative(sourceRoot, file))
      }
  }
  assert.deepEqual(violations, [])
})
