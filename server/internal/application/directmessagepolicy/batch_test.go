package directmessagepolicy

import (
	"app/internal/store"
	"testing"

	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func TestAllowedPairsMatchesLiveIndividualPolicy(t *testing.T) {
	db, err := gorm.Open(sqlite.Open("file:"+uuid.NewString()+"?mode=memory&cache=shared"), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	sql, _ := db.DB()
	t.Cleanup(func() { sql.Close() })
	if err = db.AutoMigrate(&store.User{}, &store.UserBlock{}); err != nil {
		t.Fatal(err)
	}
	a, b, c := createPolicyTestUser(t, db, "a"), createPolicyTestUser(t, db, "b"), createPolicyTestUser(t, db, "c")
	pairs := []Pair{{a.ID, b.ID}, {b.ID, a.ID}, {a.ID, c.ID}, {c.ID, b.ID}, {a.ID, b.ID}}
	if err = db.Create(&store.UserBlock{BlockerUserID: b.ID, BlockedUserID: a.ID}).Error; err != nil {
		t.Fatal(err)
	}

	for name, policy := range map[string]*Policy{"disabled": nil, "blocks": New()} {
		t.Run(name, func(t *testing.T) {
			for i := 0; i < 2; i++ {
				allowed, err := policy.AllowedPairs(db, pairs)
				if err != nil {
					t.Fatal(err)
				}
				for _, pair := range pairs {
					if got, want := allowed[pair], policy.Require(db, pair.SenderID, pair.RecipientID) == nil; got != want {
						t.Errorf("pair=%+v allowed=%v want=%v", pair, got, want)
					}
				}
				// Each pass must read the current block direction and friendship.
				if err := db.Model(&store.UserBlock{}).Where("blocker_user_id=? AND blocked_user_id=?", b.ID, a.ID).Updates(map[string]any{"blocker_user_id": a.ID, "blocked_user_id": b.ID}).Error; err != nil {
					t.Fatal(err)
				}
			}
		})
	}
}
