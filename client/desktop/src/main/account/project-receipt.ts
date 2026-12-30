import { AuthFailure } from "../../shared/auth.ts"

// 只包裹收到成功信封后的同步解析，不能把提交前校验、明确拒绝或读取失败混成写入结果未知。
export function projectReceipt<T>(parse: () => T): T {
  try {
    return parse()
  } catch (error) {
    if (
      error instanceof AuthFailure &&
      ["invalid_response", "invalid_input"].includes(error.code)
    ) {
      throw new AuthFailure(
        "unconfirmed",
        "写入响应格式不正确，结果尚未确认，请先刷新核对，不要重复操作",
      )
    }
    throw error
  }
}
