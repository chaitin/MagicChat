// 对应 resource-cache-store.ts 的 v1 路径规则。散列只能定位候选副本，不能证明内容或权限。
export function v1Hash(value) {
  return [0x811c9dc5, 0x9e3779b9]
    .map((seed) => {
      let hash = seed
      for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 0x01000193)
      return (hash >>> 0).toString(16).padStart(8, "0")
    })
    .join("")
}

export function inspectResources({ cacheIndex, files }, accounts) {
  if (cacheIndex?.version !== 1 || !cacheIndex.entries) throw Error("资源索引无效")
  const references = new Map()
  for (const account of accounts) {
    const { serverId, serverUrl } = account.target
    const key = v1Hash(serverId + "\n" + serverUrl)
    for (const message of account.messages) {
      const file = message.file
      if (!file) continue
      const identity =
        file.type === "video"
          ? "video:" + JSON.stringify([account.userId, file.fileId])
          : "attachment:" + file.fileId
      const reference = JSON.stringify([key, identity])
      if (!references.has(reference)) references.set(reference, new Map())
      const owners = references.get(reference)
      if (!owners.has(account)) owners.set(account, [])
      owners.get(account).push(message)
    }
  }
  const candidates = []
  const counts = {}
  let bytes = 0
  // files 是样本的内存清单，不将旧索引中的文件名传给文件系统。
  for (const [cacheId, entry] of Object.entries(cacheIndex.entries)) {
    const { serverKey, identity, fileName, sizeBytes } = entry
    const owners = references.get(JSON.stringify([serverKey, identity]))
    const bytesOnDisk = files[serverKey + "/files/" + fileName]?.length
    let reason
    if (
      typeof identity !== "string" ||
      cacheId !== serverKey + ":" + v1Hash(identity) ||
      !Number.isSafeInteger(sizeBytes) ||
      sizeBytes <= 0
    )
      reason = "索引异常"
    else if (bytesOnDisk === undefined) reason = "缺失"
    else if (bytesOnDisk !== sizeBytes) reason = "长度不符"
    else if (!owners) reason = "无有效引用"
    else if (owners.size !== 1) reason = "跨账号共享"
    else {
      const [[account, messages]] = owners
      if (messages.some((m) => m.file.sizeBytes !== undefined && m.file.sizeBytes !== sizeBytes))
        reason = "长度不符"
      else {
        reason = "待在线核验"
        bytes += sizeBytes
        candidates.push({ account, messages, sizeBytes })
      }
    }
    counts[reason] = (counts[reason] ?? 0) + 1
  }
  return { candidates, counts, bytes }
}
