// Worker 的结构化复制支持循环引用和 BigInt，而内核只接受 JSON。
// 仅跟踪当前路径，两个字段引用同一个普通对象不构成循环。
const invalidText = /[\uD800-\uDFFF]/u

export function isJsonInput(value: unknown, ancestors = new Set<object>()): boolean {
  if (ancestors.size > 32) return false
  if (value === null || value === undefined || typeof value === 'boolean') return true
  if (typeof value === 'string') return !invalidText.test(value)
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value !== 'object' || ancestors.has(value)) return false
  const prototype = Object.getPrototypeOf(value)
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) return false
  ancestors.add(value)
  for (const key of Object.keys(value)) {
    // 避免 getter 在校验后、宿主复制前返回另一份值。
    const property = Object.getOwnPropertyDescriptor(value, key)
    if (
      invalidText.test(key) ||
      !property ||
      !('value' in property) ||
      !isJsonInput(property.value, ancestors)
    )
      return false
  }
  ancestors.delete(value)
  return true
}
