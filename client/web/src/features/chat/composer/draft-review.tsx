import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import type { DraftController } from "@/hooks/use-conversation-drafts"
import { sdkError } from "@/sdk/errors"

export function draftReview(controller: DraftController, id: string) {
  const review = controller.reviews[id]
  if (!review) return undefined
  const resolve = (restore: boolean) => {
    void controller
      .editorFor(id)
      ?.resolveReview(review, restore)
      .catch((error) => toast.error(sdkError(error)))
  }
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-3 border-t px-5 py-3 text-sm"
    >
      <div className="min-w-0 flex-1">
        发送结果未确认，请先核对聊天记录和待发消息。
        <p className="truncate text-muted-foreground">
          {String(review.body?.text ?? "")}
        </p>
      </div>
      <Button type="button" variant="outline" onClick={() => resolve(true)}>
        恢复到输入框
      </Button>
      <Button type="button" onClick={() => resolve(false)}>
        已核对，保留后续输入
      </Button>
    </div>
  )
}
