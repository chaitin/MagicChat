import { useRTCModuleActions } from "@/features/rtc/rtc-provider";
import Video01Icon from "@hugeicons/core-free-icons/dist/esm/Video01Icon";
import AddCircleIcon from "@hugeicons/core-free-icons/dist/esm/AddCircleIcon";
import Briefcase01Icon from "@hugeicons/core-free-icons/dist/esm/Briefcase01Icon";
import BubbleChatIcon from "@hugeicons/core-free-icons/dist/esm/BubbleChatIcon";
import ScanIcon from "@hugeicons/core-free-icons/dist/esm/ScanIcon";
import UserIcon from "@hugeicons/core-free-icons/dist/esm/UserIcon";
import UserListIcon from "@hugeicons/core-free-icons/dist/esm/UserListIcon";
import { Tabs as RouterTabs, type Href, useRouter } from "expo-router";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { useSessionScope } from "@/providers/sdk-workspace";
import type { View } from "react-native";

import { AppHeader } from "@/components/navigation/app-header";
import { AppIcon } from "@/components/icons/app-icon";
import { notifyMessagesTabReselected } from "@/features/messages/messages-tab-reselect";
import { formatUnreadCount } from "@/features/messages/conversation-list-model";
import { buildCreateGroupConversationHref } from "@/navigation/conversations";
import {
  XGUIPopoverMenu,
  XGUIActionSheet,
  XGUITabbar,
  XGUITabbarItem,
  useXGUITheme,
} from "@/xgui";

const TAB_ITEMS = {
  contacts: {
    icon: UserListIcon,
    label: "通讯录",
  },
  me: {
    icon: UserIcon,
    label: "我",
  },
  messages: {
    icon: BubbleChatIcon,
    label: "消息",
  },
  projects: {
    icon: Briefcase01Icon,
    label: "办公",
  },
};

type AppTabBarProps = Parameters<
  NonNullable<ComponentProps<typeof RouterTabs>["tabBar"]>
>[0];

export default function AppTabsLayout() {
  const client = useSessionScope()?.session?.client;
  const [unread, setUnread] = useState(0);
  useEffect(
    () =>
      client?.conversations.watchUnreadSummary((summary) =>
        setUnread(summary.unmuted),
      ),
    [client],
  );
  return <AppTabs unreadMessageCount={unread} />;
}

function AppTabs({ unreadMessageCount }: { unreadMessageCount: number }) {
  const { colors } = useXGUITheme();
  const messageTitle =
    unreadMessageCount > 0
      ? `消息 (${formatUnreadCount(unreadMessageCount)})`
      : "消息";

  return (
    <RouterTabs
      initialRouteName="messages"
      tabBar={(props) => (
        <AppTabBar {...props} unreadMessageCount={unreadMessageCount} />
      )}
      screenOptions={{
        animation: "fade",
        freezeOnBlur: true,
        headerShown: true,
        sceneStyle: {
          backgroundColor: colors.background0,
        },
        tabBarHideOnKeyboard: true,
      }}
    >
      <RouterTabs.Screen
        name="messages"
        options={{
          header: () => (
            <AppTabHeader title={messageTitle} titleFontSize={16} />
          ),
          title: "消息",
        }}
      />
      <RouterTabs.Screen
        name="contacts"
        options={{
          header: () => <AppTabHeader title="通讯录" />,
          title: "通讯录",
        }}
      />
      <RouterTabs.Screen
        name="projects"
        options={{
          header: () => <AppTabHeader title="办公" />,
          title: "办公",
        }}
      />
      <RouterTabs.Screen
        name="me"
        options={{ header: () => <AppHeader title="" /> }}
      />
    </RouterTabs>
  );
}

function AppTabHeader({
  title,
  titleFontSize,
}: {
  title: string;
  titleFontSize?: number;
}) {
  const anchorRef = useRef<View>(null);
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const [meetingSheetOpen, setMeetingSheetOpen] = useState(false);
  const meetings = useRTCModuleActions();
  const { colors } = useXGUITheme();

  return (
    <>
      <AppHeader
        actions={[
          {
            buttonRef: anchorRef,
            icon: AddCircleIcon,
            iconColor: colors.textPrimary,
            label: "新增",
            onPress: () => setMenuOpen(true),
          },
        ]}
        title={title}
        titleFontSize={titleFontSize}
      />
      <XGUIPopoverMenu
        anchorRef={anchorRef}
        items={[
          ...(meetings
            ? [
                {
                  icon: (props: { color: string; size: number }) => (
                    <AppIcon icon={Video01Icon} {...props} />
                  ),
                  label: "发起会议",
                  onPress: () => {
                    setMenuOpen(false);
                    setMeetingSheetOpen(true);
                  },
                },
              ]
            : []),
          {
            icon: (props) => <AppIcon icon={BubbleChatIcon} {...props} />,
            label: "发起群聊",
            onPress: () => router.push(buildCreateGroupConversationHref()),
          },
          {
            icon: (props) => <AppIcon icon={ScanIcon} {...props} />,
            label: "扫一扫",
            onPress: () => {
              setMenuOpen(false);
              router.push("/qr-scanner" as Href);
            },
          },
        ]}
        onOpenChange={setMenuOpen}
        open={menuOpen}
        width={140}
      />
      <XGUIActionSheet
        open={meetingSheetOpen}
        onOpenChange={setMeetingSheetOpen}
        cancelLabel="取消"
        actions={(["video", "audio"] as const).map((mode) => ({
          label: mode === "video" ? "视频会议" : "语音会议",
          onPress: () => meetings?.openMeetings(mode),
        }))}
      />
    </>
  );
}

function AppTabBar({
  navigation,
  state,
  unreadMessageCount,
}: AppTabBarProps & { unreadMessageCount: number }) {
  const activeRouteName = state.routes[state.index]?.name ?? "messages";

  function handlePress(routeName: string) {
    const route = state.routes.find((item) => item.name === routeName);
    if (!route) return;

    const event = navigation.emit({
      canPreventDefault: true,
      target: route.key,
      type: "tabPress",
    });

    if (event.defaultPrevented) return;

    if (route.name === activeRouteName) {
      if (route.name === "messages" && unreadMessageCount > 0) {
        notifyMessagesTabReselected();
      }
      return;
    }

    navigation.navigate(route.name, route.params);
  }

  return (
    <XGUITabbar>
      {state.routes.map((route) => {
        const item = TAB_ITEMS[route.name as keyof typeof TAB_ITEMS];
        if (!item) return null;

        return (
          <XGUITabbarItem
            active={route.name === activeRouteName}
            icon={item.icon}
            key={route.key}
            label={item.label}
            onPress={() => handlePress(route.name)}
            unreadCount={
              route.name === "messages" ? unreadMessageCount : undefined
            }
          />
        );
      })}
    </XGUITabbar>
  );
}
