package message

import (
	"app/internal/store"
	"testing"
)

func TestSyncWindowsVisibleAndBounded(t *testing.T) {
	db := openMessageTestDB(t)
	f := insertMessageTestFixture(t, db)
	for i := 1; i <= 4; i++ {
		insertReactionTestMessage(t, db, f.conversation.ID, f.user.ID, int64(i), store.MessageSenderTypeUser)
	}
	after := int64(1)
	for _, tc := range []struct {
		after   *int64
		preview bool
		want    int64
	}{{&after, false, 2}, {nil, true, 3}} {
		pages, err := ReadWindows(db, f.user.ID, []SyncWindow{{ID: f.conversation.ID, From: 2, Through: 3, After: tc.after, Limit: 1}, {ID: f.app.ID, From: 1, Through: 2, Limit: 1}}, tc.preview)
		if err != nil {
			t.Fatal(err)
		}
		page := pages[f.conversation.ID]
		if len(page.Messages) != 1 || page.Messages[0].Seq != tc.want || page.Page.HasMoreAfter == tc.preview || len(pages[f.app.ID].Messages) != 0 {
			t.Fatalf("window %+v", page)
		}
	}
}
