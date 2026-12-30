// 用本地发行包或解包目录作为只读基线，不执行基线包中的 JS。
import ts from 'typescript'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
mkdirSync(join(root, '.build'), { recursive: true })
const temp = mkdtempSync(join(root, '.build', 'api-check-'))
function load(input, label) {
  let dir = resolve(input)
  if (!statSync(dir, { throwIfNoEntry: false }))
    throw new Error('找不到' + label + '：' + dir + '，请传入本地 npm 包或解包目录')
  if (!statSync(dir).isDirectory()) {
    const target = mkdtempSync(join(temp, 'dist-'))
    execFileSync('tar', ['-xzf', dir, '-C', target, 'package/package.json', 'package/dist'])
    dir = join(target, 'package')
  }
  const meta = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  // 旧版基线可以使用历史 npm scope，待发布包必须使用正式名称。
  if (meta.name !== '@magicchat/client-sdk' && !(label === '基线' && /^@[^/]+\/client-sdk$/.test(meta.name)))
    throw new Error(label + '不是 Client SDK')
  const entries = new Map()
  for (const [key, path] of Object.entries(meta.exports)) {
    const file = join(dir, path)
    if (!statSync(file).isFile()) throw new Error('缺少公开入口：' + key)
    if (file.endsWith('.js')) entries.set(key, file.slice(0, -3) + '.d.ts')
  }
  return { meta, entries }
}
function check(before, after) {
  const failures = []
  for (const [key, path] of Object.entries(before.meta.exports)) {
    if (after.meta.exports[key] !== path) failures.push('入口丢失或路径改变：' + key)
  }
  const files = [...before.entries.values(), ...after.entries.values()]
  // 将两个包的泛型代入同一个 T。直接比较各自未绑定的形参会把相同声明误判为不兼容。
  const pageCheck = join(temp, 'history-page.mts')
  writeFileSync(
    pageCheck,
    "function check<T>(page:import('candidate').HistoryPage<T>):import('baseline').HistoryPage<T>{return page}",
  )
  files.push(pageCheck)
  const paths = {}
  const samples = ['consumer']
  if (before.meta.version.startsWith('0.16.')) samples.push('0.16')
  // 使用独立别名，避免两个包都解析到本地项目自身的声明，掩盖调用差异。
  for (const [alias, pkg] of [
    ['baseline', before],
    ['candidate', after],
  ]) {
    for (const [entry, path] of pkg.entries) paths[alias + entry.slice(1)] = [path]
    for (const sample of samples) {
      const file = join(temp, alias + '-' + sample + '.mts')
      const source = readFileSync(join(root, 'tests/api', sample + '.mts'), 'utf8')
      writeFileSync(file, source.replaceAll('@magicchat/client-sdk', alias))
      files.push(file)
    }
  }
  const program = ts.createProgram(files, {
    paths,
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    types: ['node'],
  })
  const errors = ts.getPreEmitDiagnostics(program)
  if (errors.length)
    failures.push(
      '声明或调用样例编译失败：' +
        ts.formatDiagnostics(errors, {
          getCanonicalFileName: (s) => s,
          getCurrentDirectory: () => root,
          getNewLine: () => String.fromCharCode(10),
        }),
    )
  const checker = program.getTypeChecker()
  function symbols(file) {
    const mod = checker.getSymbolAtLocation(program.getSourceFile(file))
    return new Map(
      checker
        .getExportsOfModule(mod)
        .map((sym) => [sym.name, sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym]),
    )
  }
  for (const [key, file] of before.entries) {
    if (!after.entries.has(key)) continue
    const prev = symbols(file),
      next = symbols(after.entries.get(key))
    for (const [name, old] of prev) {
      const current = next.get(name),
        label = key + ' / ' + name
      if (!current) {
        failures.push(label + ' 已移除')
        continue
      }
      for (const kind of [ts.SymbolFlags.Type, ts.SymbolFlags.Value]) {
        if (!(old.flags & kind)) continue
        if (!(current.flags & kind)) {
          failures.push(label + ' 导出种类改变')
          continue
        }
        const asType = kind === ts.SymbolFlags.Type
        if (asType && key === '.' && name === 'HistoryPage') continue // 已经用上面的泛型调用检查。
        const get = (s) => (asType ? checker.getDeclaredTypeOfSymbol(s) : checker.getTypeOfSymbol(s))
        // 输出允许增加字段；函数的输入由 strictFunctionTypes 逆向检查。
        if (!checker.isTypeAssignableTo(get(current), get(old))) failures.push(label + ' 不再兼容旧调用')
        if (asType && name === 'Client' && !checker.isTypeAssignableTo(get(old), get(current)))
          failures.push(label + ' 旧实现无法满足新的必填接口')
      }
    }
    console.log(key + '：核对 ' + prev.size + ' 个既有导出')
  }
  if (failures.length) throw new Error(failures.join(String.fromCharCode(10)))
  console.log('入口、声明及旧调用样例通过：' + before.meta.version + ' → ' + after.meta.version)
}
try {
  const baseline = () => {
    const dir = join(root, 'artifacts')
    const files = readdirSync(dir).filter((file) => file.endsWith('-client-sdk-0.17.0.tgz'))
    if (files.length !== 1) throw new Error('请指定唯一的本地基线包路径')
    return join(dir, files[0])
  }
  const before = load(process.argv[2] ?? baseline(), '基线')
  const after = load(process.argv[3] ?? root, '当前构建')
  check(before, after)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  rmSync(temp, { recursive: true, force: true })
}
