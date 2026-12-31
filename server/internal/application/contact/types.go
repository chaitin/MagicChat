package contact

import (
	"context"
	"time"
)

const (
	IdentityTypeUser = "user"
	IdentityTypeApp  = "app"

	ContactTypeUser  = "user"
	ContactTypeApp   = "app"
	ContactTypeGroup = "group"
)

type Identity struct {
	ID   string
	Type string
}

type User struct {
	Avatar       string
	Email        string
	ID           string
	LastOnlineAt *time.Time
	Name         string
	Nickname     string
	Online       bool
	Phone        string
	Type         string
	UpdatedAt    time.Time
}

type App struct {
	Avatar        string
	CreatorUserID *string
	Description   string
	ID            string
	Name          string
	Online        bool
	Type          string
}

type GroupAvatarMember struct {
	Avatar   string
	ID       string
	Name     string
	Nickname string
	Role     string
	Type     string
}

type Group struct {
	Avatar        string
	AvatarMembers []GroupAvatarMember
	ID            string
	Joined        bool
	MemberCount   int
	Name          string
	Type          string
	Visibility    string
}

type ListCommand struct {
	AccountID string
	Keyword   string
}

type ListResult struct {
	Apps   []App
	Groups []Group
	Users  []User
}

type ListUsersCommand struct {
	AccountID string
	Keyword   string
}

type ListUsersResult struct {
	Users []User
}

type ResolveUsersCommand struct {
	UserIDs         []string
	IncludeDisabled bool // 仅 V2 按 ID 解析历史消息发送者时允许。
}

type ResolveUsersResult struct {
	Users []User
}

type UserNicknamePolicy interface {
	UserNicknameEditingAllowed(context.Context) (bool, error)
}

type ListForIdentityCommand struct {
	Identity Identity
	Keyword  string
}

type ListAppsResult struct {
	Apps []App
}

type ListGroupsResult struct {
	Groups []Group
}

type ClientService interface {
	ListMeetingTargets(context.Context, MeetingTargetQuery) (MeetingTargetPage, error)
	ListMeetingMembers(context.Context, MeetingTargetQuery) (MeetingMemberPage, error)
	List(context.Context, ListCommand) (ListResult, error)
	ListUsers(context.Context, ListUsersCommand) (ListUsersResult, error)
	ResolveUsers(context.Context, ResolveUsersCommand) (ResolveUsersResult, error)
}

type AppService interface {
	ListUsers(context.Context, ListUsersCommand) (ListUsersResult, error)
	ListAppsForIdentity(context.Context, ListForIdentityCommand) (ListAppsResult, error)
	ListGroupsForIdentity(context.Context, ListForIdentityCommand) (ListGroupsResult, error)
}
