package conversation

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"app/internal/appregistry"
	"app/internal/store"

	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

func TestServiceUpdatesAndClearsGroupAnnouncement(t *testing.T) {
	db := openConversationTestDB(t)
	now := time.Date(2026, 7, 30, 6, 0, 0, 0, time.UTC)
	owner := insertConversationTestUser(t, db, "owner-announcement@example.com", "Owner", now)
	member := insertConversationTestUser(t, db, "admin-announcement@example.com", "Admin", now)
	notifications := &conversationNotificationRecorder{db: db}
	service := NewService(Dependencies{DB: db, Notifications: notifications, Now: func() time.Time { return now }})

	created, err := service.CreateGroup(context.Background(), CreateGroupCommand{
		Actor: actorFromTestUser(owner), Name: "Announcement group", MemberIDs: []string{member.ID},
	})
	if err != nil {
		t.Fatalf("create group: %v", err)
	}
	if created.Conversation.Announcement != "" {
		t.Fatalf("new group announcement = %q", created.Conversation.Announcement)
	}

	now = now.Add(time.Minute)
	updated, err := service.UpdateAnnouncement(context.Background(), UpdateAnnouncementCommand{
		Actor: actorFromTestUser(owner), Announcement: "  本周五发布 🚀  ", ConversationID: created.Conversation.ID,
	})
	if err != nil {
		t.Fatalf("update announcement: %v", err)
	}
	if updated.Conversation.Announcement != "本周五发布 🚀" || updated.Message == nil {
		t.Fatalf("updated = %#v", updated)
	}
	if updated.Message.Summary != "Owner 更新了群公告" {
		t.Fatalf("summary = %q", updated.Message.Summary)
	}
	var body groupAnnouncementUpdatedSystemEventBody
	if err := json.Unmarshal(updated.Message.Body, &body); err != nil {
		t.Fatalf("decode system event: %v", err)
	}
	if body.Event != systemEventGroupAnnouncementUpdated || body.Announcement != "本周五发布 🚀" || body.Actor.ID != owner.ID {
		t.Fatalf("body = %#v", body)
	}

	unchanged, err := service.UpdateAnnouncement(context.Background(), UpdateAnnouncementCommand{
		Actor: actorFromTestUser(owner), Announcement: "本周五发布 🚀", ConversationID: created.Conversation.ID,
	})
	if err != nil || unchanged.Message != nil {
		t.Fatalf("unchanged = %#v, err = %v", unchanged, err)
	}

	if err := db.Model(&store.ConversationMember{}).Where(
		"conversation_id = ? AND member_type = ? AND member_id = ?", created.Conversation.ID, store.ConversationMemberTypeUser, member.ID,
	).Update("role", store.ConversationMemberRoleAdmin).Error; err != nil {
		t.Fatalf("promote admin: %v", err)
	}
	now = now.Add(time.Minute)
	adminUpdated, err := service.UpdateAnnouncement(context.Background(), UpdateAnnouncementCommand{
		Actor: actorFromTestUser(member), Announcement: "管理员公告", ConversationID: created.Conversation.ID,
	})
	if err != nil || adminUpdated.Conversation.Announcement != "管理员公告" {
		t.Fatalf("admin update = %#v, err = %v", adminUpdated, err)
	}

	now = now.Add(time.Minute)
	cleared, err := service.UpdateAnnouncement(context.Background(), UpdateAnnouncementCommand{
		Actor: actorFromTestUser(owner), Announcement: " \n\t ", ConversationID: created.Conversation.ID,
	})
	if err != nil || cleared.Conversation.Announcement != "" || cleared.Message == nil {
		t.Fatalf("cleared = %#v, err = %v", cleared, err)
	}
	if cleared.Message.Summary != "Owner 清空了群公告" {
		t.Fatalf("clear summary = %q", cleared.Message.Summary)
	}
	if notifications.messages != 4 {
		t.Fatalf("published messages = %d, want 4", notifications.messages)
	}
	recipients := make(map[string]struct{}, len(notifications.lastMessageUserIDs))
	for _, userID := range notifications.lastMessageUserIDs {
		recipients[userID] = struct{}{}
	}
	if _, ownerNotified := recipients[owner.ID]; !ownerNotified {
		t.Fatalf("owner missing from realtime recipients: %v", notifications.lastMessageUserIDs)
	}
	if _, memberNotified := recipients[member.ID]; !memberNotified {
		t.Fatalf("member missing from realtime recipients: %v", notifications.lastMessageUserIDs)
	}
}

func TestServiceRejectsInvalidGroupAnnouncementUpdates(t *testing.T) {
	db := openConversationTestDB(t)
	now := time.Date(2026, 7, 30, 7, 0, 0, 0, time.UTC)
	owner := insertConversationTestUser(t, db, "owner-invalid-announcement@example.com", "Owner", now)
	member := insertConversationTestUser(t, db, "member-invalid-announcement@example.com", "Member", now)
	service := NewService(Dependencies{DB: db, Now: func() time.Time { return now }})
	group, err := service.CreateGroup(context.Background(), CreateGroupCommand{
		Actor: actorFromTestUser(owner), Name: "Announcement permissions", MemberIDs: []string{member.ID},
	})
	if err != nil {
		t.Fatalf("create group: %v", err)
	}

	if _, err := service.UpdateAnnouncement(context.Background(), UpdateAnnouncementCommand{
		Actor: actorFromTestUser(member), Announcement: "无权修改", ConversationID: group.Conversation.ID,
	}); ErrorCodeOf(err) != CodeForbidden {
		t.Fatalf("member error = %v", err)
	}
	if _, err := service.UpdateAnnouncement(context.Background(), UpdateAnnouncementCommand{
		Actor: actorFromTestUser(owner), Announcement: strings.Repeat("群", 201), ConversationID: group.Conversation.ID,
	}); ErrorCodeOf(err) != CodeInvalidRequest || ErrorMessage(err) != "群公告不能超过 200 个字符" {
		t.Fatalf("length error = %v", err)
	}
	if accepted, err := service.UpdateAnnouncement(context.Background(), UpdateAnnouncementCommand{
		Actor: actorFromTestUser(owner), Announcement: strings.Repeat("群", 200), ConversationID: group.Conversation.ID,
	}); err != nil || accepted.Conversation.Announcement != strings.Repeat("群", 200) {
		t.Fatalf("200 unicode chars = %#v, err = %v", accepted, err)
	}

	direct, err := service.CreateDirect(context.Background(), CreateDirectCommand{Actor: actorFromTestUser(owner), UserID: member.ID})
	if err != nil {
		t.Fatalf("create direct: %v", err)
	}
	if _, err := service.UpdateAnnouncement(context.Background(), UpdateAnnouncementCommand{
		Actor: actorFromTestUser(owner), Announcement: "私聊公告", ConversationID: direct.Conversation.ID,
	}); ErrorCodeOf(err) != CodeForbidden {
		t.Fatalf("direct error = %v", err)
	}
}

func TestServiceGroupNameRequiresManager(t *testing.T) {
	db := openConversationTestDB(t)
	now := time.Date(2026, 9, 23, 10, 0, 0, 0, time.UTC)
	owner := insertConversationTestUser(t, db, "owner-name@example.com", "Owner", now)
	member := insertConversationTestUser(t, db, "member-name@example.com", "Member", now)
	service := NewService(Dependencies{DB: db, Now: func() time.Time { return now }})
	created, err := service.CreateGroup(context.Background(), CreateGroupCommand{
		Actor: actorFromTestUser(owner), Name: "Original", MemberIDs: []string{member.ID},
	})
	if err != nil {
		t.Fatalf("create group: %v", err)
	}
	groupID := created.Conversation.ID
	for _, name := range []string{"Changed", "Original"} {
		if _, err := service.UpdateName(context.Background(), UpdateNameCommand{
			Actor: actorFromTestUser(member), ConversationID: groupID, Name: name,
		}); ErrorCodeOf(err) != CodeForbidden {
			t.Fatalf("ordinary member update %q: %v", name, err)
		}
	}
	if _, err := service.SetMemberRole(context.Background(), SetMemberRoleCommand{
		Actor: actorFromTestUser(owner), ConversationID: groupID,
		MemberType: store.ConversationMemberTypeUser, MemberID: member.ID, Role: store.ConversationMemberRoleAdmin,
	}); err != nil {
		t.Fatalf("promote admin: %v", err)
	}
	updated, err := service.UpdateName(context.Background(), UpdateNameCommand{
		Actor: actorFromTestUser(member), ConversationID: groupID, Name: "Admin renamed",
	})
	if err != nil || updated.Conversation.Name != "Admin renamed" {
		t.Fatalf("admin update = %#v, err = %v", updated, err)
	}
	updated, err = service.UpdateName(context.Background(), UpdateNameCommand{
		Actor: actorFromTestUser(owner), ConversationID: groupID, Name: "Owner renamed",
	})
	if err != nil || updated.Conversation.Name != "Owner renamed" {
		t.Fatalf("owner update = %#v, err = %v", updated, err)
	}
}

func TestServiceGroupLifecyclePublishesAfterCommit(t *testing.T) {
	db := openConversationTestDB(t)
	now := time.Date(2026, 7, 15, 6, 0, 0, 0, time.UTC)
	owner := insertConversationTestUser(t, db, "owner@example.com", "Owner", now)
	member := insertConversationTestUser(t, db, "member@example.com", "Member", now)
	project := store.Project{ID: uuid.NewString(), Name: "Release", OwnerUserID: owner.ID, CreatedByUserID: owner.ID, CreatedAt: now, UpdatedAt: now}
	if err := db.Create(&project).Error; err != nil {
		t.Fatalf("create project: %v", err)
	}
	notifications := &conversationNotificationRecorder{db: db}
	service := NewService(Dependencies{DB: db, Notifications: notifications, Now: func() time.Time { return now }})

	created, err := service.CreateGroup(context.Background(), CreateGroupCommand{
		Actor: actorFromTestUser(owner), Name: " Release group ",
		MemberIDs: []string{member.ID}, ProjectIDs: []string{project.ID},
	})
	if err != nil {
		t.Fatalf("create group: %v", err)
	}
	if created.Conversation.Name != "Release group" || created.Message == nil || created.Message.Seq != 1 {
		t.Fatalf("created = %#v", created)
	}
	if sender := created.Conversation.LastMessageSender; sender == nil || sender.Type != store.MessageSenderTypeSystem || sender.Name != "系统" {
		t.Fatalf("created last message sender = %#v", sender)
	}
	if notifications.messages != 1 || !notifications.sawCommittedMessage {
		t.Fatalf("notifications = %#v", notifications)
	}
	var links int64
	if err := db.Model(&store.ProjectGroup{}).Where("conversation_id = ? AND project_id = ?", created.Conversation.ID, project.ID).Count(&links).Error; err != nil || links != 1 {
		t.Fatalf("project links = %d, err = %v", links, err)
	}

	unchanged, err := service.AddMembers(context.Background(), AddMembersCommand{
		Actor: actorFromTestUser(owner), ConversationID: created.Conversation.ID, MemberIDs: []string{member.ID},
	})
	if err != nil {
		t.Fatalf("add existing member: %v", err)
	}
	if unchanged.Message != nil || notifications.messages != 1 {
		t.Fatalf("unchanged mutation = %#v, notifications = %d", unchanged, notifications.messages)
	}

	now = now.Add(time.Minute)
	updated, err := service.UpdateName(context.Background(), UpdateNameCommand{Actor: actorFromTestUser(owner), ConversationID: created.Conversation.ID, Name: "Renamed"})
	if err != nil {
		t.Fatalf("update name: %v", err)
	}
	if updated.Message == nil || updated.Message.Seq != 2 || notifications.messages != 2 {
		t.Fatalf("updated = %#v, notifications = %d", updated, notifications.messages)
	}

	now = now.Add(time.Minute)
	if _, err := service.Dissolve(context.Background(), DissolveCommand{Actor: actorFromTestUser(owner), ConversationID: created.Conversation.ID}); err != nil {
		t.Fatalf("dissolve: %v", err)
	}
	if notifications.removals != 1 || !notifications.sawCommittedRemoval {
		t.Fatalf("removal notifications = %#v", notifications)
	}
	if err := db.Model(&store.ProjectGroup{}).Where("conversation_id = ?", created.Conversation.ID).Count(&links).Error; err != nil || links != 0 {
		t.Fatalf("remaining links = %d, err = %v", links, err)
	}
}

func TestServiceDirectAndAppConversationsRemainIdempotent(t *testing.T) {
	db := openConversationTestDB(t)
	now := time.Date(2026, 7, 15, 6, 0, 0, 0, time.UTC)
	owner := insertConversationTestUser(t, db, "owner@example.com", "Owner", now)
	member := insertConversationTestUser(t, db, "member@example.com", "Member", now)
	service := NewService(Dependencies{DB: db, Now: func() time.Time { return now }})

	first, err := service.CreateDirect(context.Background(), CreateDirectCommand{Actor: actorFromTestUser(owner), UserID: member.ID})
	if err != nil || !first.Created {
		t.Fatalf("first direct = %#v, err = %v", first, err)
	}
	second, err := service.CreateDirect(context.Background(), CreateDirectCommand{Actor: actorFromTestUser(owner), UserID: member.ID})
	if err != nil || second.Created || second.Conversation.ID != first.Conversation.ID {
		t.Fatalf("second direct = %#v, err = %v", second, err)
	}

	app := store.App{ID: uuid.NewString(), Name: "Assistant", Enabled: true, Visibility: store.AppVisibilityPublic, ConnectionSecret: "secret", CreatedAt: now, UpdatedAt: now}
	if err := db.Create(&app).Error; err != nil {
		t.Fatalf("create app: %v", err)
	}
	appFirst, err := service.CreateApp(context.Background(), CreateAppCommand{Actor: actorFromTestUser(owner), AppID: app.ID})
	if err != nil || !appFirst.Created {
		t.Fatalf("first app = %#v, err = %v", appFirst, err)
	}
	appSecond, err := service.CreateApp(context.Background(), CreateAppCommand{Actor: actorFromTestUser(owner), AppID: app.ID})
	if err != nil || appSecond.Created || appSecond.Conversation.ID != appFirst.Conversation.ID {
		t.Fatalf("second app = %#v, err = %v", appSecond, err)
	}

	memberID := member.ID
	restricted := store.App{ID: uuid.NewString(), Name: "Restricted", CreatorUserID: &memberID, Enabled: true, Visibility: store.AppVisibilityRestricted, ConnectionSecret: "restricted", CreatedAt: now, UpdatedAt: now}
	if err := db.Create(&restricted).Error; err != nil {
		t.Fatalf("create restricted app: %v", err)
	}
	if err := db.Create(&store.AppUserGrant{AppID: restricted.ID, UserID: owner.ID, GrantedByUserID: &memberID, CreatedAt: now}).Error; err != nil {
		t.Fatalf("create app user grant: %v", err)
	}
	if opened, err := service.CreateApp(context.Background(), CreateAppCommand{Actor: actorFromTestUser(owner), AppID: restricted.ID}); err != nil || !opened.Created {
		t.Fatalf("open granted app = %#v, err = %v", opened, err)
	}
}

func TestServiceAppSearchDoesNotMatchHiddenNickname(t *testing.T) {
	db := openConversationTestDB(t)
	now := time.Date(2026, 7, 15, 6, 0, 0, 0, time.UTC)
	owner := insertConversationTestUser(t, db, "owner-search@example.com", "Owner", now)
	member := insertConversationTestUser(t, db, "member-search@example.com", "Member", now)
	if err := db.Model(&store.User{}).Where("id = ?", member.ID).Update("nickname", "Hidden Alias").Error; err != nil {
		t.Fatal(err)
	}
	service := NewService(Dependencies{DB: db, NicknamePolicy: fixedConversationNicknamePolicy(false), Now: func() time.Time { return now }})
	if _, err := service.CreateDirect(context.Background(), CreateDirectCommand{Actor: actorFromTestUser(owner), UserID: member.ID}); err != nil {
		t.Fatal(err)
	}

	result, err := service.ListForActor(context.Background(), AppListCommand{ActorID: owner.ID, Keyword: "hidden alias", Limit: 20})
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Conversations) != 0 {
		t.Fatalf("conversations = %#v, want hidden nickname excluded", result.Conversations)
	}
}

type fixedConversationNicknamePolicy bool

func (policy fixedConversationNicknamePolicy) UserNicknameEditingAllowed(context.Context) (bool, error) {
	return bool(policy), nil
}

func TestServiceAppConversationUsesCurrentAppProfile(t *testing.T) {
	db := openConversationTestDB(t)
	now := time.Date(2026, 7, 17, 6, 0, 0, 0, time.UTC)
	owner := insertConversationTestUser(t, db, "app-owner@example.com", "Owner", now)
	app := store.App{
		ID: uuid.NewString(), Name: "Old name", Avatar: "/old.webp", Enabled: true,
		Visibility: store.AppVisibilityPublic, ConnectionSecret: "secret", CreatedAt: now, UpdatedAt: now,
	}
	if err := db.Create(&app).Error; err != nil {
		t.Fatalf("create app: %v", err)
	}
	service := NewService(Dependencies{DB: db, Now: func() time.Time { return now }})
	created, err := service.CreateApp(context.Background(), CreateAppCommand{Actor: actorFromTestUser(owner), AppID: app.ID})
	if err != nil || !created.Created {
		t.Fatalf("create app conversation = %#v, err = %v", created, err)
	}

	if err := db.Model(&store.App{}).Where("id = ?", app.ID).Updates(map[string]any{
		"name": "New name", "avatar": "/new.webp", "updated_at": now.Add(time.Minute),
	}).Error; err != nil {
		t.Fatalf("update app profile: %v", err)
	}
	var stored store.Conversation
	if err := db.First(&stored, "id = ?", created.Conversation.ID).Error; err != nil {
		t.Fatalf("load stored conversation: %v", err)
	}
	listed, err := service.loadItem(db, stored, owner.ID)
	if err != nil {
		t.Fatalf("load app conversation item: %v", err)
	}
	if listed.Name != "New name" || listed.Avatar != "/new.webp" {
		t.Fatalf("listed app conversation profile = %#v", listed)
	}
	reopened, err := service.CreateApp(context.Background(), CreateAppCommand{Actor: actorFromTestUser(owner), AppID: app.ID})
	if err != nil || reopened.Created {
		t.Fatalf("reopen app conversation = %#v, err = %v", reopened, err)
	}
	if reopened.Conversation.Name != "New name" || reopened.Conversation.Avatar != "/new.webp" {
		t.Fatalf("app conversation profile = %#v", reopened.Conversation)
	}
}

func TestServiceUsesInvitingUsersAppAccessForGroupMembers(t *testing.T) {
	db := openConversationTestDB(t)
	now := time.Date(2026, 7, 16, 11, 0, 0, 0, time.UTC)
	owner := insertConversationTestUser(t, db, "group-owner@example.com", "Owner", now)
	other := insertConversationTestUser(t, db, "group-other@example.com", "Other", now)
	ownerID := owner.ID
	privateApp := store.App{
		ID: uuid.NewString(), Name: "Private App", CreatorUserID: &ownerID, Enabled: true,
		Visibility: store.AppVisibilityCreator, ConnectionSecret: "private", CreatedAt: now, UpdatedAt: now,
	}
	otherID := other.ID
	restrictedApp := store.App{
		ID: uuid.NewString(), Name: "Restricted App", CreatorUserID: &otherID, Enabled: true,
		Visibility: store.AppVisibilityRestricted, ConnectionSecret: "restricted", CreatedAt: now, UpdatedAt: now,
	}
	inaccessibleApp := store.App{
		ID: uuid.NewString(), Name: "Inaccessible App", CreatorUserID: &otherID, Enabled: true,
		Visibility: store.AppVisibilityCreator, ConnectionSecret: "inaccessible", CreatedAt: now, UpdatedAt: now,
	}
	publicApp := store.App{
		ID: uuid.NewString(), Name: "Public App", CreatorUserID: &ownerID, Enabled: true,
		Visibility: store.AppVisibilityPublic, ConnectionSecret: "public", CreatedAt: now, UpdatedAt: now,
	}
	disabledOwner := insertConversationTestUser(t, db, "disabled-app-owner@example.com", "Disabled", now)
	if err := db.Model(&store.User{}).Where("id = ?", disabledOwner.ID).Update("status", store.UserStatusDisabled).Error; err != nil {
		t.Fatalf("disable app owner: %v", err)
	}
	disabledOwnerApp := store.App{
		ID: uuid.NewString(), Name: "Disabled Owner App", CreatorUserID: &disabledOwner.ID, Enabled: true,
		Visibility: store.AppVisibilityPublic, ConnectionSecret: "disabled-owner-public", CreatedAt: now, UpdatedAt: now,
	}
	if err := db.Create(&[]store.App{privateApp, restrictedApp, inaccessibleApp, publicApp, disabledOwnerApp}).Error; err != nil {
		t.Fatalf("create apps: %v", err)
	}
	if err := db.Create(&store.AppUserGrant{AppID: restrictedApp.ID, UserID: owner.ID, GrantedByUserID: &otherID, CreatedAt: now}).Error; err != nil {
		t.Fatalf("create app grant: %v", err)
	}
	service := NewService(Dependencies{DB: db, Now: func() time.Time { return now }})
	created, err := service.CreateGroup(context.Background(), CreateGroupCommand{
		Actor: actorFromTestUser(owner), Name: "Private app group", AppIDs: []string{privateApp.ID},
	})
	if err != nil || created.Conversation.MemberCount != 3 {
		t.Fatalf("private app group = %#v, err = %v", created, err)
	}
	if _, err := service.CreateApp(context.Background(), CreateAppCommand{
		Actor: actorFromTestUser(owner), AppID: disabledOwnerApp.ID,
	}); ErrorCodeOf(err) != CodeNotFound {
		t.Fatalf("disabled owner app conversation error = %v", err)
	}
	if _, err := service.CreateGroup(context.Background(), CreateGroupCommand{
		Actor: actorFromTestUser(owner), Name: "Disabled owner app group", AppIDs: []string{disabledOwnerApp.ID},
	}); ErrorCodeOf(err) != CodeInvalidRequest || ErrorMessage(err) != "所选应用不存在、已停用或你无权访问" {
		t.Fatalf("disabled owner app group error = %v", err)
	}
	if _, err := service.CreateGroup(context.Background(), CreateGroupCommand{
		Actor: actorFromTestUser(owner), Name: "Inaccessible app group", AppIDs: []string{inaccessibleApp.ID},
	}); ErrorCodeOf(err) != CodeInvalidRequest || ErrorMessage(err) != "所选应用不存在、已停用或你无权访问" {
		t.Fatalf("inaccessible app group error = %v", err)
	}
	publicGroup, err := service.CreateGroup(context.Background(), CreateGroupCommand{
		Actor: actorFromTestUser(owner), Name: "Public app group", AppIDs: []string{publicApp.ID},
	})
	if err != nil || publicGroup.Conversation.MemberCount != 3 {
		t.Fatalf("public app group = %#v, err = %v", publicGroup, err)
	}
	if _, err := service.AddMembers(context.Background(), AddMembersCommand{
		Actor: actorFromTestUser(owner), ConversationID: publicGroup.Conversation.ID, AppIDs: []string{restrictedApp.ID},
	}); err != nil {
		t.Fatalf("add granted app: %v", err)
	}
	if _, err := service.AddMembers(context.Background(), AddMembersCommand{
		Actor: actorFromTestUser(owner), ConversationID: publicGroup.Conversation.ID, AppIDs: []string{inaccessibleApp.ID},
	}); ErrorCodeOf(err) != CodeInvalidRequest || ErrorMessage(err) != "所选应用不存在、已停用或你无权访问" {
		t.Fatalf("add inaccessible app error = %v", err)
	}
	if _, err := service.AddMembers(context.Background(), AddMembersCommand{
		Actor: actorFromTestUser(owner), ConversationID: publicGroup.Conversation.ID, MemberIDs: []string{uuid.NewString()},
	}); ErrorCodeOf(err) != CodeInvalidRequest || ErrorMessage(err) != "成员不存在或已禁用" {
		t.Fatalf("add missing member error = %v", err)
	}
	if _, err := service.CreateGroupAsApplication(context.Background(), CreateGroupAsApplicationCommand{
		AppID: publicApp.ID, Name: "Application group", MemberIDs: []string{owner.ID}, AppIDs: []string{privateApp.ID},
	}); ErrorCodeOf(err) != CodeInvalidRequest || ErrorMessage(err) != "只有已启用且所有人可见的应用才能加入群聊" {
		t.Fatalf("application adds private app error = %v", err)
	}
}

func TestServiceOnlyGroupManagersCanInviteApplications(t *testing.T) {
	db := openConversationTestDB(t)
	now := time.Date(2026, 7, 24, 1, 0, 0, 0, time.UTC)
	owner := insertConversationTestUser(t, db, "invite-owner@example.com", "Owner", now)
	admin := insertConversationTestUser(t, db, "invite-admin@example.com", "Admin", now)
	member := insertConversationTestUser(t, db, "invite-member@example.com", "Member", now)
	userInvitee := insertConversationTestUser(t, db, "user-invitee@example.com", "User Invitee", now)
	mixedInvitee := insertConversationTestUser(t, db, "mixed-invitee@example.com", "Mixed Invitee", now)
	ownerID := owner.ID
	ownerApp := store.App{
		ID: uuid.NewString(), Name: "Owner App", CreatorUserID: &ownerID, Enabled: true,
		Visibility: store.AppVisibilityPublic, ConnectionSecret: "owner-app", CreatedAt: now, UpdatedAt: now,
	}
	adminApp := store.App{
		ID: uuid.NewString(), Name: "Admin App", CreatorUserID: &ownerID, Enabled: true,
		Visibility: store.AppVisibilityPublic, ConnectionSecret: "admin-app", CreatedAt: now, UpdatedAt: now,
	}
	deniedApp := store.App{
		ID: uuid.NewString(), Name: "Denied App", CreatorUserID: &ownerID, Enabled: true,
		Visibility: store.AppVisibilityPublic, ConnectionSecret: "denied-app", CreatedAt: now, UpdatedAt: now,
	}
	if err := db.Create(&[]store.App{ownerApp, adminApp, deniedApp}).Error; err != nil {
		t.Fatalf("create apps: %v", err)
	}
	service := NewService(Dependencies{DB: db, Now: func() time.Time { return now }})
	created, err := service.CreateGroup(context.Background(), CreateGroupCommand{
		Actor: actorFromTestUser(owner), Name: "Application invite permissions",
		MemberIDs: []string{admin.ID, member.ID},
	})
	if err != nil {
		t.Fatalf("create group: %v", err)
	}
	if err := db.Model(&store.ConversationMember{}).
		Where("conversation_id = ? AND member_type = ? AND member_id = ?", created.Conversation.ID, store.ConversationMemberTypeUser, admin.ID).
		Update("role", store.ConversationMemberRoleAdmin).Error; err != nil {
		t.Fatalf("promote admin: %v", err)
	}

	if _, err := service.AddMembers(context.Background(), AddMembersCommand{
		Actor: actorFromTestUser(member), ConversationID: created.Conversation.ID, MemberIDs: []string{userInvitee.ID},
	}); err != nil {
		t.Fatalf("ordinary member adds user: %v", err)
	}

	if _, err := service.AddMembers(context.Background(), AddMembersCommand{
		Actor: actorFromTestUser(member), ConversationID: created.Conversation.ID,
		MemberIDs: []string{mixedInvitee.ID}, AppIDs: []string{deniedApp.ID},
	}); ErrorCodeOf(err) != CodeForbidden || ErrorMessage(err) != "只有群主或管理员可以邀请应用加入群聊" {
		t.Fatalf("ordinary member mixed invite error = %v", err)
	}
	for _, candidate := range []struct {
		memberType string
		memberID   string
	}{{store.ConversationMemberTypeUser, mixedInvitee.ID}, {store.ConversationMemberTypeApp, deniedApp.ID}} {
		var count int64
		if err := db.Model(&store.ConversationMember{}).
			Where("conversation_id = ? AND member_type = ? AND member_id = ?", created.Conversation.ID, candidate.memberType, candidate.memberID).
			Count(&count).Error; err != nil || count != 0 {
			t.Fatalf("denied candidate %s/%s count = %d, err = %v", candidate.memberType, candidate.memberID, count, err)
		}
	}
	var afterDenied store.Conversation
	if err := db.First(&afterDenied, "id = ?", created.Conversation.ID).Error; err != nil {
		t.Fatalf("load group after denied invite: %v", err)
	}
	if afterDenied.LastMessageSeq != 2 {
		t.Fatalf("last message seq after denied invite = %d, want 2", afterDenied.LastMessageSeq)
	}

	if _, err := service.AddMembers(context.Background(), AddMembersCommand{
		Actor: actorFromTestUser(owner), ConversationID: created.Conversation.ID, AppIDs: []string{ownerApp.ID},
	}); err != nil {
		t.Fatalf("owner adds app: %v", err)
	}
	if _, err := service.AddMembers(context.Background(), AddMembersCommand{
		Actor: actorFromTestUser(admin), ConversationID: created.Conversation.ID, AppIDs: []string{adminApp.ID},
	}); err != nil {
		t.Fatalf("admin adds app: %v", err)
	}
}

type conversationNotificationRecorder struct {
	db                  *gorm.DB
	lastMessageUserIDs  []string
	messages            int
	removals            int
	sawCommittedMessage bool
	sawCommittedRemoval bool
}

func (r *conversationNotificationRecorder) PublishConversationMessage(_ context.Context, userIDs []string, message Message) {
	r.messages++
	r.lastMessageUserIDs = append([]string(nil), userIDs...)
	var count int64
	if err := r.db.Model(&store.Message{}).Where("id = ?", message.ID).Count(&count).Error; err == nil && count == 1 {
		r.sawCommittedMessage = true
	}
}

func (r *conversationNotificationRecorder) PublishConversationRemoved(_ context.Context, _ []string, conversationID string) {
	r.removals++
	var conversation store.Conversation
	if err := r.db.First(&conversation, "id = ?", conversationID).Error; err == nil && conversation.Status == store.ConversationStatusDissolved {
		r.sawCommittedRemoval = true
	}
}

func (*conversationNotificationRecorder) PublishConversationRestored(context.Context, []string, string) {
}

func (*conversationNotificationRecorder) PublishConversationPinUpdated(context.Context, []string, ConversationPinEvent) {
}
func (*conversationNotificationRecorder) PublishConversationReadUpdated(context.Context, []string, ReadResult) {
}

func (*conversationNotificationRecorder) PublishConversationMuteUpdated(context.Context, []string, ConversationMuteEvent) {
}

func (*conversationNotificationRecorder) PublishTopicEvent(context.Context, []string, TopicEvent) {}

func openConversationTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open("file:"+uuid.NewString()+"?mode=memory&cache=shared"), &gorm.Config{})
	if err != nil {
		t.Fatalf("open database: %v", err)
	}
	if err := db.AutoMigrate(
		&store.User{}, &store.App{}, &store.AppUserGrant{}, &store.Conversation{}, &store.ConversationMember{},
		&store.ConversationUserPreference{},
		&store.DirectConversation{}, &store.AppConversation{}, &store.Message{}, &store.MessageRegistry{},
		&store.ConversationTopic{}, &store.ConversationTopicParticipant{},
		&store.ConversationEvent{},
		&store.AppEventOutbox{},
		&store.Project{}, &store.ProjectGroup{},
	); err != nil {
		t.Fatalf("migrate database: %v", err)
	}
	if err := db.Create(&store.App{ID: appregistry.AIAssistantAppID, Name: appregistry.AIAssistantDefaultName, Enabled: true, Visibility: store.AppVisibilityPublic, ConnectionSecret: "test-assistant-secret"}).Error; err != nil {
		t.Fatalf("create assistant app: %v", err)
	}
	return db
}

func insertConversationTestUser(t *testing.T, db *gorm.DB, email, name string, now time.Time) store.User {
	t.Helper()
	user := store.User{ID: uuid.NewString(), Email: email, Name: name, Avatar: store.DefaultUserAvatar, PasswordHash: "hash", Status: store.UserStatusActive, CreatedAt: now, UpdatedAt: now}
	if err := db.Create(&user).Error; err != nil {
		t.Fatalf("create user: %v", err)
	}
	return user
}

func actorFromTestUser(user store.User) Actor {
	return Actor{ID: user.ID, Email: user.Email, Name: user.Name, Nickname: user.Nickname, Avatar: user.Avatar}
}
