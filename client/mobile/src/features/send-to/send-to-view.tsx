import { Stack } from "expo-router";
import { useMemo, useState } from "react";
import { Alert, FlatList, Keyboard, View } from "react-native";
import { ContentState } from "@/components/feedback/content-state";
import { KeyboardAwareScreen } from "@/components/layout/keyboard-aware-screen";
import { AppHeader } from "@/components/navigation/app-header";
import type { ClientConversation } from "@/core/models";
import type { ServerTarget } from "@/core/server-target";
import { orderConversations } from "@/domain/conversations/conversation-order";
import {
  HalfScreenSearchInput,
  HalfScreenSelectionRow,
} from "@/features/conversation/half-screen-selection-controls";
import { ConversationAvatar } from "@/features/messages/conversation-avatar";
import {
  toggleSendTarget,
  type SendTargetRequest,
} from "@/navigation/send-target";
import { XGUIButton, useXGUITheme } from "@/xgui";

export function SendToView({
  request,
  onBack,
  session,
  conversations,
  submitting,
  send,
  routed = false,
  title,
}: {
  request: Pick<SendTargetRequest, "purpose">;
  title?: string;
  onBack: () => void;
  session: ServerTarget;
  conversations: ClientConversation[];
  submitting: boolean;
  send: (ids: string[]) => Promise<void>;
  routed?: boolean;
}) {
  const { colors } = useXGUITheme();
  const [keyword, setKeyword] = useState("");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const available = useMemo(
    () =>
      orderConversations(
        conversations.filter(
          (item) => !item.topic?.archived && item.canSend !== false,
        ),
      ),
    [conversations],
  );
  const visible = useMemo(() => {
    const normalized = keyword.trim().toLocaleLowerCase();
    return available.filter(
      (item) =>
        !normalized || item.name.toLocaleLowerCase().includes(normalized),
    );
  }, [available, keyword]);
  const selectedIds = available
    .filter((item) => selected.has(item.id))
    .map((item) => item.id);

  return (
    <KeyboardAwareScreen
      edges={["bottom"]}
      scrollable={false}
      contentBackground={colors.background2}
    >
      {routed ? (
        <Stack.Screen options={{ gestureEnabled: !submitting }} />
      ) : null}
      <AppHeader
        onBackPress={() => {
          if (!submitting) onBack();
        }}
        title={
          title ?? (request.purpose === "namecard" ? "发送名片" : "转发消息")
        }
        headerAction={
          <XGUIButton
            accessibilityLabel="发送"
            disabled={selectedIds.length === 0 || submitting}
            loading={submitting}
            size="mini"
            onPress={() => {
              Keyboard.dismiss();
              void send(selectedIds);
            }}
            style={{ height: 32, minWidth: 64 }}
            textStyle={{ fontSize: 15, lineHeight: 20 }}
          >
            {selectedIds.length > 0 ? `发送(${selectedIds.length})` : "发送"}
          </XGUIButton>
        }
      />
      <View style={{ backgroundColor: colors.background0, paddingTop: 10 }}>
        <HalfScreenSearchInput
          onChangeText={setKeyword}
          placeholder="搜索会话"
          value={keyword}
        />
      </View>
      <FlatList
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingBottom: 20,
          flexGrow: visible.length === 0 ? 1 : undefined,
        }}
        data={visible}
        extraData={{ selected, submitting }}
        keyboardShouldPersistTaps="handled"
        keyExtractor={(item) => item.id}
        ListEmptyComponent={
          <ContentState
            message={keyword.trim() ? "没有匹配的会话" : "暂无可发送的会话"}
          />
        }
        renderItem={({ item }) => (
          <HalfScreenSelectionRow
            accessibilityLabel={`${selected.has(item.id) ? "取消选择" : "选择"}会话 ${item.name}`}
            checkbox
            checkboxPosition="end"
            leading={
              <ConversationAvatar
                conversation={item}
                server={session}
                size={32}
              />
            }
            onPress={() => {
              if (submitting) return;
              if (
                !routed &&
                selectedIds.length >= 20 &&
                !selected.has(item.id)
              ) {
                Alert.alert("最多选择 20 个会话");
                return;
              }
              setSelected((current) =>
                toggleSendTarget(current, item.id, request.purpose),
              );
            }}
            selected={selected.has(item.id)}
            title={item.name}
          />
        )}
        showsVerticalScrollIndicator={false}
      />
    </KeyboardAwareScreen>
  );
}
