package client

import (
	"net/http"
	"time"

	contactapp "app/internal/application/contact"

	"github.com/labstack/echo/v4"
)

type ContactAPI struct {
	contacts contactapp.ClientService
}

type contactAppResponse struct {
	Avatar        string  `json:"avatar" example:"/assets/apps/assistant.webp"`
	CreatorUserID *string `json:"creator_user_id"`
	Description   string  `json:"description" example:"AI 助手"`
	ID            string  `json:"id" example:"7f8d8b84-6d2c-4b12-9a8a-019a7e2787d4"`
	Name          string  `json:"name" example:"茉莉"`
	Online        bool    `json:"online" example:"false"`
	Type          string  `json:"type" example:"app"`
}

type contactGroupResponse struct {
	Avatar        string                             `json:"avatar" example:"/assets/avatars/groups/07.webp"`
	AvatarMembers []contactGroupAvatarMemberResponse `json:"avatar_members,omitempty"`
	ID            string                             `json:"id" example:"7f8d8b84-6d2c-4b12-9a8a-019a7e2787d4"`
	Joined        bool                               `json:"joined" example:"false"`
	MemberCount   int                                `json:"member_count" example:"8"`
	Name          string                             `json:"name" example:"IM探索"`
	Type          string                             `json:"type" example:"group"`
	Visibility    string                             `json:"visibility" example:"public"`
}

type contactGroupAvatarMemberResponse struct {
	Avatar   string `json:"avatar,omitempty"`
	ID       string `json:"id"`
	Name     string `json:"name,omitempty"`
	Nickname string `json:"nickname,omitempty"`
	Role     string `json:"role"`
	Type     string `json:"type"`
}

type resolveUsersRequest struct {
	UserIDs []string `json:"user_ids" validate:"max=500"`
}

type resolveUsersResponse struct {
	Users []contactUserResponse `json:"users"`
}

type contactUserResponse struct {
	Avatar       string    `json:"avatar" example:"/assets/avatars/builtin/07.webp"`
	Email        string    `json:"email" example:"user@example.com"`
	ID           string    `json:"id" example:"7f8d8b84-6d2c-4b12-9a8a-019a7e2787d4"`
	LastOnlineAt *string   `json:"last_online_at" example:"2026-07-03T01:00:00Z"`
	Name         string    `json:"name" example:"张三"`
	Nickname     string    `json:"nickname" example:"小张"`
	Online       bool      `json:"online" example:"true"`
	Phone        string    `json:"phone" example:"+8613812345678"`
	Type         string    `json:"type" example:"user"`
	UpdatedAt    time.Time `json:"updated_at" format:"date-time"`
}

type listClientContactsResponse struct {
	Apps          []contactAppResponse   `json:"apps"`
	DirectoryMode string                 `json:"directory_mode" enums:"organization"`
	Groups        []contactGroupResponse `json:"groups"`
	UserIDs       []string               `json:"user_ids"`
}

type listContactUsersResponse struct {
	UserIDs []string `json:"user_ids"`
}

func NewContactAPI(contacts contactapp.ClientService) *ContactAPI {
	return &ContactAPI{contacts: contacts}
}

func (a *ContactAPI) RegisterRoutes(group *echo.Group) {
	group.GET("/rtc/targets", a.meetingTargets)
	group.GET("/rtc/targets/:id/members", a.meetingTargets)
	group.GET("/contacts", a.list)
	group.GET("/contacts/users", a.listUsers)
	group.POST("/users/resolve", a.resolveUsers)
}

// list godoc
//
// @Summary 列出通讯录
// @Description 普通用户获取统一通讯录。返回对当前用户可见的应用、启用用户，以及当前用户已加入或公开的 active 群组。
// @Tags 客户端通讯录
// @Produce json
// @Success 200 {object} successEnvelope{data=listClientContactsResponse}
// @Failure 401 {object} errorEnvelope
// @Failure 500 {object} errorEnvelope
// @Router /api/client/contacts [get]
func (a *ContactAPI) list(c echo.Context) error {
	current, ok := CurrentAccount(c)
	if !ok {
		return writeFailure(c, http.StatusInternalServerError, string(contactapp.CodeInternal), "服务端错误")
	}
	result, err := a.contacts.List(c.Request().Context(), contactapp.ListCommand{
		AccountID: current.ID,
		Keyword:   c.QueryParam("keyword"),
	})
	if err != nil {
		return writeContactError(c, err)
	}
	return writeSuccess(c, http.StatusOK, listClientContactsResponse{
		Apps: newContactAppsResponse(result.Apps), DirectoryMode: "organization",
		Groups: newContactGroupsResponse(result.Groups), UserIDs: contactUserIDs(result.Users),
	})
}

// listUsers godoc
//
// @Summary 列出通讯录用户
// @Description 普通用户获取通讯录用户 ID。返回所有启用用户，包含当前用户；keyword 会搜索名称、昵称、邮箱和手机号。
// @Tags 客户端通讯录
// @Produce json
// @Param keyword query string false "搜索关键字，匹配名称、昵称、邮箱或手机号"
// @Success 200 {object} successEnvelope{data=listContactUsersResponse}
// @Failure 401 {object} errorEnvelope
// @Failure 500 {object} errorEnvelope
// @Router /api/client/contacts/users [get]
func (a *ContactAPI) listUsers(c echo.Context) error {
	current, ok := CurrentAccount(c)
	if !ok {
		return writeFailure(c, http.StatusInternalServerError, string(contactapp.CodeInternal), "服务端错误")
	}
	result, err := a.contacts.ListUsers(c.Request().Context(), contactapp.ListUsersCommand{AccountID: current.ID, Keyword: c.QueryParam("keyword")})
	if err != nil {
		return writeContactError(c, err)
	}
	return writeSuccess(c, http.StatusOK, listContactUsersResponse{UserIDs: contactUserIDs(result.Users)})
}

// resolveUsers godoc
//
// @Summary 批量解析用户资料
// @Description 根据用户 ID 批量返回启用用户的资料，每次最多 500 个。
// @Tags 客户端通讯录
// @Accept json
// @Produce json
// @Param request body resolveUsersRequest true "用户 ID"
// @Success 200 {object} successEnvelope{data=resolveUsersResponse}
// @Failure 400 {object} errorEnvelope
// @Failure 401 {object} errorEnvelope
// @Failure 500 {object} errorEnvelope
// @Router /api/client/users/resolve [post]
func (a *ContactAPI) resolveUsers(c echo.Context) error {
	var request resolveUsersRequest
	if err := c.Bind(&request); err != nil {
		return writeFailure(c, http.StatusBadRequest, string(contactapp.CodeInvalidRequest), "请求格式错误")
	}
	result, err := a.contacts.ResolveUsers(c.Request().Context(), contactapp.ResolveUsersCommand{UserIDs: request.UserIDs})
	if err != nil {
		return writeContactError(c, err)
	}
	return writeSuccess(c, http.StatusOK, resolveUsersResponse{Users: newContactUsersResponse(result.Users)})
}

func newContactAppsResponse(values []contactapp.App) []contactAppResponse {
	result := make([]contactAppResponse, 0, len(values))
	for _, value := range values {
		result = append(result, contactAppResponse{
			Avatar: value.Avatar, CreatorUserID: value.CreatorUserID, Description: value.Description, ID: value.ID,
			Name: value.Name, Online: value.Online, Type: value.Type,
		})
	}
	return result
}

func newContactGroupsResponse(values []contactapp.Group) []contactGroupResponse {
	result := make([]contactGroupResponse, 0, len(values))
	for _, value := range values {
		var avatarMembers []contactGroupAvatarMemberResponse
		if value.AvatarMembers != nil {
			avatarMembers = make([]contactGroupAvatarMemberResponse, 0, len(value.AvatarMembers))
			for _, member := range value.AvatarMembers {
				response := contactGroupAvatarMemberResponse{ID: member.ID, Role: member.Role, Type: member.Type}
				if member.Type == contactapp.ContactTypeApp {
					response.Avatar = member.Avatar
					response.Name = member.Name
				}
				avatarMembers = append(avatarMembers, response)
			}
		}
		result = append(result, contactGroupResponse{
			Avatar: value.Avatar, AvatarMembers: avatarMembers, ID: value.ID, Joined: value.Joined,
			MemberCount: value.MemberCount, Name: value.Name, Type: value.Type, Visibility: value.Visibility,
		})
	}
	return result
}

func contactUserIDs(values []contactapp.User) []string {
	result := make([]string, 0, len(values))
	for _, value := range values {
		result = append(result, value.ID)
	}
	return result
}

func newContactUsersResponse(values []contactapp.User) []contactUserResponse {
	result := make([]contactUserResponse, 0, len(values))
	for _, value := range values {
		var lastOnlineAt *string
		if value.LastOnlineAt != nil {
			formatted := value.LastOnlineAt.UTC().Format(time.RFC3339)
			lastOnlineAt = &formatted
		}
		result = append(result, contactUserResponse{
			Avatar: value.Avatar, Email: value.Email, ID: value.ID, LastOnlineAt: lastOnlineAt,
			Name: value.Name, Nickname: value.Nickname, Online: value.Online, Phone: value.Phone, Type: value.Type, UpdatedAt: value.UpdatedAt,
		})
	}
	return result
}

func writeContactError(c echo.Context, err error) error {
	status := http.StatusInternalServerError
	switch contactapp.ErrorCodeOf(err) {
	case contactapp.CodeInvalidRequest:
		status = http.StatusBadRequest
	case contactapp.CodeNotFound:
		status = http.StatusNotFound
	case contactapp.CodeConflict:
		status = http.StatusConflict
	}
	return writeFailure(c, status, string(contactapp.ErrorCodeOf(err)), contactapp.ErrorMessage(err))
}
