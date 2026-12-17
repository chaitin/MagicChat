package groupavatar

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"io"
	"testing"
	"time"

	"app/internal/store"
	"github.com/chai2010/webp"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

type memoryStore struct {
	onPut   func()
	failure error
	data    []byte
	writes  int
	result  []byte
}

func (s *memoryStore) ReadAvatar(context.Context, string) ([]byte, error) { return s.data, s.failure }
func (s *memoryStore) PruneGenerated(context.Context, string, string, string, time.Time) error {
	return nil
}
func (s *memoryStore) PutPublic(_ context.Context, key string, r io.Reader, _ int64, _ string) (string, error) {
	s.writes++
	if s.onPut != nil {
		s.onPut()
	}
	data, err := io.ReadAll(r)
	s.result = data
	return "https://assets.test/" + key, err
}

func TestGroupAvatar(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{DisableForeignKeyConstraintWhenMigrating: true})
	if err != nil {
		t.Fatal(err)
	}
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	check(db.AutoMigrate(&store.Conversation{}, &store.ConversationMember{}, &store.User{}, &store.App{}, &store.ClientEntityChange{}))
	check(store.InstallClientEntityChanges(db))
	check(db.Create(&store.Conversation{ID: "g", Kind: "group", Status: "active"}).Error)
	check(db.Create(&store.User{ID: "a", Avatar: "black"}).Error)
	check(db.Create(&store.ConversationMember{ConversationID: "g", MemberType: "user", MemberID: "a"}).Error)
	var buf bytes.Buffer
	src := image.NewGray(image.Rect(0, 0, 32, 32))
	check(webp.Encode(&buf, src, nil))
	blobs := &memoryStore{data: buf.Bytes()}
	w := New(db, blobs)
	now := time.Now().UTC()
	run := func(hours int) {
		_, err := w.process(context.Background(), now.Add(time.Duration(hours)*time.Hour))
		check(err)
	}
	run(0)
	check(db.Model(&store.ConversationMember{}).Where("member_id='a'").Update("role", "owner").Error)
	var before store.ClientEntityChange
	check(db.Where("type='group'").First(&before).Error)
	run(24)
	var change store.ClientEntityChange
	check(db.Where("type='group'").First(&change).Error)
	if blobs.writes != 1 || change.Revision != before.Revision {
		t.Fatal(blobs.writes, change)
	}
	for n := 2; n <= 9; n++ {
		id := string(rune('a' + n - 1))
		check(db.Create(&store.User{ID: id, Email: id + "@example.test", Avatar: "black"}).Error)
		check(db.Create(&store.ConversationMember{ConversationID: "g", MemberType: "user", MemberID: id}).Error)
		if n == 2 {
			run(25)
			if blobs.writes != 1 {
				t.Fatal("cooldown")
			}
		}
		run(n * 24)
		if blobs.writes != n {
			t.Fatal(n, blobs.writes)
		}
	}
	img, err := webp.Decode(bytes.NewReader(blobs.result))
	check(err)
	if img.Bounds().Dx() != 256 || color.GrayModel.Convert(img.At(210, 210)).(color.Gray).Y > 32 || color.GrayModel.Convert(img.At(1, 1)).(color.Gray).Y < 220 {
		t.Fatal("invalid layout", img.Bounds(), img.At(210, 210), img.At(1, 1))
	}
	check(db.Model(&store.ConversationMember{}).Where("member_id='b'").Update("left_at", now).Error)
	check(db.Model(&store.Conversation{}).Where("id='g'").Update("name", "rename").Error)
	blobs.failure = io.ErrUnexpectedEOF
	if _, err := w.process(context.Background(), now.Add(240*time.Hour)); err == nil {
		t.Fatal("expected temporary error")
	}
	blobs.failure = nil
	w = New(db, blobs)
	run(240)
	if blobs.writes != 9 {
		t.Fatal("retry too early")
	}
	blobs.onPut = func() {
		check(db.Model(&store.ConversationMember{}).Where("member_id='c'").Update("left_at", now).Error)
	}
	run(241)
	var pending store.Conversation
	check(db.First(&pending).Error)
	if pending.AvatarNextGenerateAt == nil || pending.AvatarGeneratedAt.After(now.Add(216*time.Hour)) {
		t.Fatal("lost concurrent membership change")
	}
	blobs.onPut = nil
	run(242)
	check(db.Model(&store.ConversationMember{}).Where("member_id='d'").Update("left_at", now).Error)
	check(db.Model(&store.Conversation{}).Where("id='g'").Update("avatar", "custom").Error)
	run(300)
	var group store.Conversation
	check(db.First(&group).Error)
	if group.EffectiveAvatar() != "custom" || group.GeneratedAvatar == "" || blobs.writes != 11 || group.AvatarNextGenerateAt != nil {
		t.Fatal(group)
	}
}
