package client

import (
	"net/http"
	"strconv"

	contactapp "app/internal/application/contact"

	"github.com/labstack/echo/v4"
)

func (a *ContactAPI) meetingTargets(c echo.Context) error {
	c.Response().Header().Set("Cache-Control", "no-store")
	current, ok := CurrentAccount(c)
	if !ok {
		return writeFailure(c, http.StatusUnauthorized, "unauthorized", "请先登录")
	}
	offset, limit := 0, 20
	var err error
	if raw := c.QueryParam("offset"); raw != "" {
		offset, err = strconv.Atoi(raw)
		if err != nil {
			return writeFailure(c, 400, "invalid_request", "分页参数不正确")
		}
	}
	if raw := c.QueryParam("limit"); raw != "" {
		limit, err = strconv.Atoi(raw)
		if err != nil {
			return writeFailure(c, 400, "invalid_request", "分页参数不正确")
		}
	}
	query := contactapp.MeetingTargetQuery{AccountID: current.ID, GroupID: c.Param("id"), Kind: c.QueryParam("kind"), Keyword: c.QueryParam("keyword"), Offset: offset, Limit: limit}
	if query.GroupID != "" {
		page, err := a.contacts.ListMeetingMembers(c.Request().Context(), query)
		if err != nil {
			return writeContactError(c, err)
		}
		return writeSuccess(c, 200, page)
	}
	page, err := a.contacts.ListMeetingTargets(c.Request().Context(), query)
	if err != nil {
		return writeContactError(c, err)
	}
	return writeSuccess(c, 200, page)
}
