package contact

import (
	"app/internal/store"
	"context"
	"fmt"
	"testing"
	"time"
)

func TestMeetingTargetsPagesAreBoundedAndSeparated(t *testing.T) {
	db := openContactTestDB(t)
	now := time.Now()
	me := insertContactTestUser(t, db, "me@test.invalid", "Me", store.UserStatusActive, now)
	for i := 0; i < 45; i++ {
		insertContactTestUser(t, db, fmt.Sprintf("%02d@test.invalid", i), fmt.Sprintf("User %02d", i), store.UserStatusActive, now)
	}
	for i := 0; i < 25; i++ {
		group := insertContactTestGroup(t, db, me.ID, fmt.Sprintf("Group %02d", i), "private", now)
		if err := db.Create(&store.ConversationMember{ConversationID: group.ID, MemberType: "user", MemberID: me.ID, Role: "member"}).Error; err != nil {
			t.Fatal(err)
		}
	}
	insertContactTestGroup(t, db, me.ID, "Public but not joined", "public", now)
	service := NewService(Dependencies{DB: db})
	for kind, total := range map[string]int{"user": 45, "group": 25} {
		seen := map[string]bool{}
		offset := 0
		for {
			page, err := service.ListMeetingTargets(context.Background(), MeetingTargetQuery{AccountID: me.ID, Kind: kind, Offset: offset, Limit: 20})
			if err != nil {
				t.Fatal(err)
			}
			if len(page.Items) > 20 {
				t.Fatal("unbounded page")
			}
			for _, item := range page.Items {
				if item.Type != kind || item.ID == me.ID || seen[item.ID] {
					t.Fatalf("unexpected item: %+v", item)
				}
				seen[item.ID] = true
			}
			if page.NextOffset == nil {
				break
			}
			if *page.NextOffset <= offset {
				t.Fatal("non advancing offset")
			}
			offset = *page.NextOffset
		}
		if len(seen) != total {
			t.Fatalf("%s: got %d want %d", kind, len(seen), total)
		}
	}
	page, err := service.ListMeetingTargets(context.Background(), MeetingTargetQuery{AccountID: me.ID, Kind: "user", Keyword: "User 44", Limit: 20})
	if err != nil || len(page.Items) != 1 || page.Items[0].Name != "User 44" {
		t.Fatalf("search: %+v %v", page, err)
	}
	_, err = service.ListMeetingTargets(context.Background(), MeetingTargetQuery{AccountID: me.ID, Kind: "user", Limit: 1000})
	if err == nil {
		t.Fatal("unbounded limit accepted")
	}
}

func TestMeetingTargetsUseOrganizationDirectoryAndNicknamePolicy(t *testing.T) {
	db := openContactTestDB(t)
	now := time.Now()
	me := insertContactTestUser(t, db, "me@test.invalid", "Me", store.UserStatusActive, now)
	friend := insertContactTestUser(t, db, "friend@test.invalid", "Friend", store.UserStatusActive, now)
	insertContactTestUser(t, db, "other@test.invalid", "Other", store.UserStatusActive, now)
	if err := db.Model(&store.User{}).Where("id = ?", friend.ID).Update("nickname", "Hidden Alias").Error; err != nil {
		t.Fatal(err)
	}
	s := NewService(Dependencies{DB: db, NicknamePolicy: fixedNicknamePolicy(false)})
	page, err := s.ListMeetingTargets(context.Background(), MeetingTargetQuery{AccountID: me.ID, Kind: "user"})
	if err != nil || len(page.Items) != 2 || page.Items[0].ID != friend.ID || page.Items[0].Name != "Friend" {
		t.Fatalf("friend scope: %+v %v", page, err)
	}
	page, err = s.ListMeetingTargets(context.Background(), MeetingTargetQuery{AccountID: me.ID, Kind: "user", Keyword: "hidden"})
	if err != nil || len(page.Items) != 0 {
		t.Fatalf("hidden nickname search: %+v %v", page, err)
	}
}

func TestMeetingMembersArePagedAndRequireMembership(t *testing.T) {
	db := openContactTestDB(t)
	now := time.Now()
	me := insertContactTestUser(t, db, "me@test.invalid", "Me", store.UserStatusActive, now)
	group := insertContactTestGroup(t, db, me.ID, "Group", "private", now)
	if err := db.Create(&store.ConversationMember{ConversationID: group.ID, MemberType: "user", MemberID: me.ID, Role: "owner"}).Error; err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 25; i++ {
		u := insertContactTestUser(t, db, fmt.Sprintf("%d@test.invalid", i), "Member", store.UserStatusActive, now)
		if err := db.Create(&store.ConversationMember{ConversationID: group.ID, MemberType: "user", MemberID: u.ID, Role: "member"}).Error; err != nil {
			t.Fatal(err)
		}
	}
	s := NewService(Dependencies{DB: db})
	cmd := MeetingTargetQuery{AccountID: me.ID, GroupID: group.ID, Limit: 20}
	first, err := s.ListMeetingMembers(context.Background(), cmd)
	if err != nil || len(first.UserIDs) != 20 || first.NextOffset == nil {
		t.Fatalf("first: %+v %v", first, err)
	}
	cmd.Offset = *first.NextOffset
	second, err := s.ListMeetingMembers(context.Background(), cmd)
	if err != nil || len(second.UserIDs) != 5 || second.NextOffset != nil {
		t.Fatalf("second: %+v %v", second, err)
	}
	cmd.AccountID = second.UserIDs[0]
	cmd.GroupID = insertContactTestGroup(t, db, me.ID, "Not joined", "public", now).ID
	_, err = s.ListMeetingMembers(context.Background(), cmd)
	if ErrorCodeOf(err) != CodeNotFound {
		t.Fatalf("outsider: %v", err)
	}
}
