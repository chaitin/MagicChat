package servicedelegation

import "slices"

// Provider-side scope contract derived from meeting HTTP operations at
// 7a4fba8e788e1af0d9e594b88a8d0a3228dae81b. These names describe bounded
// control-plane actions; media admission and persistent sessions stay separate.
var magicMeetScopeCatalog = []ScopeDefinition{
	{"magicmeet.meetings.read", "查询可见会议列表及详情快照"},
	{"magicmeet.meetings.create", "创建会议或呼叫（邀请需额外批准）"},
	{"magicmeet.meetings.write", "修改会议设置及锁定状态"},
	{"magicmeet.meetings.end", "结束会议或取消呼叫"},
	{"magicmeet.meetings.leave", "退出当前用户已绑定的设备连接"},
	{"magicmeet.invitations.create", "邀请用户或群并建立相应可见范围"},
	{"magicmeet.invitations.respond", "接受或拒绝当前用户的邀请（不含媒体入会）"},
	{"magicmeet.participants.write", "修改当前用户的举手状态"},
	{"magicmeet.participants.manage", "管理参会者角色、移出及音频限制"},
	{"magicmeet.microphone.request", "请求指定参会设备开麦（不自动开启麦克风）"},
	{"magicmeet.microphone.respond", "回应当前用户设备绑定的开麦请求"},
	{"magicmeet.links.read", "读取会议分享链接及配置"},
	{"magicmeet.links.write", "开启、更新、轮换或关闭会议分享链接"},
	{"magicmeet.preferences.read", "读取当前用户及已绑定设备的会议偏好"},
	{"magicmeet.preferences.write", "修改当前用户及已绑定设备的会议偏好"},
}

func MagicMeetScopeCatalog() []ScopeDefinition { return slices.Clone(magicMeetScopeCatalog) }

func knownMagicMeetScope(scope string) bool {
	for _, definition := range magicMeetScopeCatalog {
		if definition.Scope == scope {
			return true
		}
	}
	return false
}
