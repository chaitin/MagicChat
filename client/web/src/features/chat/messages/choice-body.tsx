import * as React from "react"
import { toast } from "sonner"
import { cn } from "@/lib/utils"
import {
  type ClientMessage,
  type ClientMessageChoiceState,
} from "@/lib/client-data-api"
import { type MentionLabelResolver } from "@/lib/message-mentions"
import { MessageMarkdown } from "@/components/message-markdown"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { messageReactionChipToneClassName } from "@/components/conversation/message-reaction-styles"
import { TextMessageBody } from "./text-body"

export function MessageChoiceBody({
  align,
  body,
  canRespond,
  choice,
  currentUserId,
  mentionLabelResolver,
  messageId,
  onRespond,
  showResponseCounts,
}: {
  align: "start" | "end"
  body: Extract<ClientMessage["body"], { type: "choice" }>
  canRespond: boolean
  choice?: ClientMessageChoiceState
  currentUserId: string
  mentionLabelResolver: MentionLabelResolver
  messageId: string
  onRespond?: (optionIds: string[]) => Promise<void>
  showResponseCounts: boolean
}) {
  const answered = Boolean(choice?.myOptionIds.length)
  const [draftOptionIds, setDraftOptionIds] = React.useState<string[]>([])
  const [submitting, setSubmitting] = React.useState(false)
  const selectedOptionIds = answered
    ? (choice?.myOptionIds ?? [])
    : draftOptionIds

  const choiceOptions = body.options

  const countsByOptionId = new Map(
    choice?.options.map((option) => [option.id, option.responseCount]) ?? []
  )

  async function submitResponse() {
    if (!onRespond || answered || selectedOptionIds.length === 0) {
      return
    }
    setSubmitting(true)
    try {
      await onRespond(selectedOptionIds)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "提交选择失败")
    } finally {
      setSubmitting(false)
    }
  }

  function toggleMultipleOption(optionId: string, checked: boolean) {
    setDraftOptionIds((current) =>
      checked
        ? choiceOptions
            .map((option) => option.id)
            .filter((id) => id === optionId || current.includes(id))
        : current.filter((id) => id !== optionId)
    )
  }

  return (
    <div className="w-120 max-w-full" data-slot="choice-message">
      <div className="mb-3">
        {body.contentType === "markdown" ? (
          <MessageMarkdown
            content={body.content}
            currentUserId={currentUserId}
            mentionLabelResolver={mentionLabelResolver}
          />
        ) : (
          <TextMessageBody
            content={body.content}
            currentUserId={currentUserId}
            mentionLabelResolver={mentionLabelResolver}
          />
        )}
      </div>
      {body.selection === "single" ? (
        <RadioGroup
          className="gap-2"
          disabled={!canRespond || answered || submitting}
          onValueChange={(value) => setDraftOptionIds([value])}
          value={selectedOptionIds[0] ?? ""}
        >
          {choiceOptions.map((option) => (
            <ChoiceOptionRow
              align={align}
              control={
                <RadioGroupItem
                  aria-label={option.label}
                  id={`${messageId}-${option.id}`}
                  value={option.id}
                />
              }
              count={countsByOptionId.get(option.id) ?? 0}
              htmlFor={`${messageId}-${option.id}`}
              key={option.id}
              label={option.label}
              selected={selectedOptionIds.includes(option.id)}
              showResponseCount={showResponseCounts}
            />
          ))}
        </RadioGroup>
      ) : (
        <div className="grid gap-2">
          {choiceOptions.map((option) => (
            <ChoiceOptionRow
              align={align}
              control={
                <Checkbox
                  aria-label={option.label}
                  checked={selectedOptionIds.includes(option.id)}
                  disabled={!canRespond || answered || submitting}
                  id={`${messageId}-${option.id}`}
                  onCheckedChange={(checked) =>
                    toggleMultipleOption(option.id, checked === true)
                  }
                />
              }
              count={countsByOptionId.get(option.id) ?? 0}
              htmlFor={`${messageId}-${option.id}`}
              key={option.id}
              label={option.label}
              selected={selectedOptionIds.includes(option.id)}
              showResponseCount={showResponseCounts}
            />
          ))}
        </div>
      )}
      {!answered && (
        <div className="mt-3 border-t border-foreground/10 pt-3">
          <Button
            className="w-full"
            disabled={
              !canRespond || submitting || selectedOptionIds.length === 0
            }
            onClick={() => void submitResponse()}
            size="sm"
            type="button"
            variant="outline"
          >
            {submitting ? "提交中..." : "提交"}
          </Button>
        </div>
      )}
    </div>
  )
}

function ChoiceOptionRow({
  align,
  control,
  count,
  htmlFor,
  label,
  selected,
  showResponseCount,
}: {
  align: "start" | "end"
  control: React.ReactNode
  count: number
  htmlFor: string
  label: string
  selected: boolean
  showResponseCount: boolean
}) {
  return (
    <label
      className={cn(
        "flex min-w-0 items-center gap-2 rounded-md border border-foreground/10 px-3 py-2 transition-colors",
        selected && "border-teal-500/50 bg-teal-500/10"
      )}
      htmlFor={htmlFor}
    >
      {control}
      <span className="min-w-0 flex-1 wrap-break-word">{label}</span>
      {showResponseCount && (
        <Badge
          className={cn(
            "shrink-0 tabular-nums",
            messageReactionChipToneClassName[align]
          )}
          variant="secondary"
        >
          {count}
        </Badge>
      )}
    </label>
  )
}
