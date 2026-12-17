package client

import (
	"encoding/json"
	"net/http"

	"app/internal/application/entitysync"

	"github.com/labstack/echo/v4"
)

func resolveHandler(limit int, resolve func(echo.Context, string, []entitysync.VersionedID) error) echo.HandlerFunc {
	return func(c echo.Context) error {
		account, ok := CurrentAccount(c)
		if !ok {
			return writeFailure(c, http.StatusUnauthorized, "unauthorized", "请先登录")
		}
		var input struct {
			Items []entitysync.VersionedID `json:"items"`
		}
		if !decodeSync(c, &input) || len(input.Items) == 0 || len(input.Items) > limit {
			return invalidSync(c)
		}
		ids := make([]string, len(input.Items))
		for i, item := range input.Items {
			if item.Version != nil && *item.Version < 0 {
				return invalidSync(c)
			}
			ids[i] = item.ID
		}
		if !validateIDs(ids) {
			return invalidSync(c)
		}
		for i, id := range ids {
			input.Items[i].ID = id
		}
		return resolve(c, account.ID, input.Items)
	}
}

func (a SyncAPI) resolveUsers(c echo.Context, _ string, items []entitysync.VersionedID) error {
	users, result, err := a.entities.ResolveUsers(c.Request().Context(), items)
	if err != nil {
		return syncFailure(c, err)
	}
	profiles := newContactUsersResponse(users)
	return writeProfiles(c, "users", result, len(profiles), func(i int) (string, any) {
		user := profiles[i]
		return user.ID, struct {
			contactUserResponse
			Version int64 `json:"version"`
		}{user, result.Versions[user.ID]}
	})
}

func (a SyncAPI) resolveApps(c echo.Context, accountID string, items []entitysync.VersionedID) error {
	apps, result, err := a.entities.ResolveApps(c.Request().Context(), accountID, items)
	if err != nil {
		return syncFailure(c, err)
	}
	profiles := newContactAppsResponse(apps)
	return writeProfiles(c, "apps", result, len(profiles), func(i int) (string, any) {
		app := profiles[i]
		return app.ID, struct {
			contactAppResponse
			Version int64 `json:"version"`
		}{app, result.Versions[app.ID]}
	})
}

func (a SyncAPI) resolveGroups(c echo.Context, accountID string, items []entitysync.VersionedID) error {
	q := c.QueryParams()
	include := q.Get("include_members")
	if q.Has("include_members") && include != "true" && include != "false" {
		return invalidSync(c)
	}
	groups, result, err := a.entities.ResolveGroupProfiles(c.Request().Context(), accountID, items, include != "false")
	if err != nil {
		return syncFailure(c, err)
	}
	return writeProfiles(c, "groups", result, len(groups), func(i int) (string, any) {
		return groups[i].ID, groups[i]
	})
}

func writeProfiles(c echo.Context, field string, result entitysync.Resolution, count int, profile func(int) (string, any)) error {
	// 为最多 500 个 UUID、数组分隔符和响应外层保留空间。
	const budget = maxSyncBytes - 32768
	remaining := budget
	values := make([]json.RawMessage, 0, count)
	deferred := []string{}
	for i := range count {
		id, value := profile(i)
		data, err := json.Marshal(value)
		if err != nil {
			return syncFailure(c, err)
		}
		if len(data) > budget {
			return writeFailure(c, http.StatusRequestEntityTooLarge, "item_too_large", "单项资料过大")
		}
		if len(data) > remaining {
			deferred = append(deferred, id)
			continue
		}
		remaining -= len(data) + 1
		values = append(values, data)
	}
	return writeSuccess(c, http.StatusOK, map[string]any{
		field: values, "unchanged": result.Unchanged, "removed": result.Removed, "deferred": deferred,
	})
}
