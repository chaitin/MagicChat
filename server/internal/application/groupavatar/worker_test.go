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
	data   []byte
	writes int
	result []byte
}

func (s *memoryStore) ReadAvatar(context.Context, string) ([]byte, error) { return s.data, nil }
func (s *memoryStore) PutPublic(_ context.Context, key string, r io.Reader, _ int64, _ string) (string, error) {
	s.writes++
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
	check(db.Create(&store.Conversation{ID: "g", Kind: "group", Status: "active"}).Error)
	check(db.Create(&store.User{ID: "a", Avatar: "black"}).Error)
	check(db.Create(&store.ConversationMember{ConversationID: "g", MemberType: "user", MemberID: "a"}).Error)
	check(store.InstallClientEntityChanges(db))
	var buf bytes.Buffer
	src := image.NewGray(image.Rect(0, 0, 32, 32))
	check(webp.Encode(&buf, src, nil))
	blobs := &memoryStore{data: buf.Bytes()}
	w := New(db, blobs)
	now := time.Now().UTC()
	run := func(hours int) {
		check(w.generate(context.Background(), "g", true, now.Add(time.Duration(hours)*time.Hour)))
	}
	run(0)
	run(24)
	var change store.ClientEntityChange
	check(db.First(&change).Error)
	if blobs.writes != 1 || change.Revision != 1 {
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
	check(db.Model(&store.Conversation{}).Where("id='g'").Update("avatar", "custom").Error)
	run(240)
	var group store.Conversation
	check(db.First(&group).Error)
	if group.EffectiveAvatar() != "custom" || group.GeneratedAvatar == "" || blobs.writes != 9 {
		t.Fatal(group)
	}
}
