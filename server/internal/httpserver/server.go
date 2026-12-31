package httpserver

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"

	adminapi "app/internal/api/http/admin"
	clientapi "app/internal/api/http/client"
	oidcapi "app/internal/api/http/oidc"
	"app/internal/appconnection"
	"app/internal/application/account"
	"app/internal/application/accountdeactivation"
	"app/internal/application/adminauth"
	appapp "app/internal/application/app"
	"app/internal/application/clientsync"
	contactapp "app/internal/application/contact"
	conversationapp "app/internal/application/conversation"
	"app/internal/application/dashboard"
	"app/internal/application/directmessagepolicy"
	documentapp "app/internal/application/document"
	"app/internal/application/emailauth"
	entitycardapp "app/internal/application/entitycard"
	"app/internal/application/entitysync"
	externalauthapp "app/internal/application/externalauth"
	fileapp "app/internal/application/file"
	"app/internal/application/groupavatar"
	"app/internal/application/identityprovider"
	messageapp "app/internal/application/message"
	messagecontentapp "app/internal/application/messagecontent"
	mobilepushapp "app/internal/application/mobilepush"
	"app/internal/application/oidcprovider"
	projectapp "app/internal/application/project"
	reportapp "app/internal/application/report"
	"app/internal/application/rtcintegration"
	searchapp "app/internal/application/search"
	settingsapp "app/internal/application/settings"
	"app/internal/application/sticker"
	taskapp "app/internal/application/task"
	userblockapp "app/internal/application/userblock"
	"app/internal/application/usermanagement"
	"app/internal/config"
	externalauthinfra "app/internal/infrastructure/externalauth"
	"app/internal/infrastructure/filestorage"
	mailinfra "app/internal/infrastructure/mail"
	searchinfra "app/internal/infrastructure/search"
	contracts "app/internal/meetingprotocol"
	"app/internal/realtime"
	"app/internal/store"

	"github.com/labstack/echo/v4"
	echoSwagger "github.com/swaggo/echo-swagger"
	"gorm.io/gorm"
)

type Server struct {
	db                  *gorm.DB
	cfg                 config.Config
	accounts            *account.Service
	clientAccounts      *clientapi.AccountAPI
	clientEmailAuth     *clientapi.EmailAuthAPI
	adminAuth           *adminauth.Service
	adminAuthAPI        *adminapi.AuthAPI
	userManagement      *usermanagement.Service
	adminUsers          *adminapi.UserAPI
	dashboard           *dashboard.Service
	adminDashboard      *adminapi.DashboardAPI
	identityProviders   *identityprovider.Service
	adminProviders      *adminapi.IdentityProviderAPI
	externalAuth        *externalauthapp.Service
	clientExternalAuth  *clientapi.ExternalAuthAPI
	apps                *appapp.Service
	adminApps           *adminapi.AppAPI
	clientApps          *clientapi.AppAPI
	files               *fileapp.Service
	clientFiles         *clientapi.FileAPI
	contacts            *contactapp.Service
	clientContacts      *clientapi.ContactAPI
	conversations       *conversationapp.Service
	clientConversations *clientapi.ConversationAPI
	messages            *messageapp.Service
	messageContents     *messagecontentapp.Service
	clientMessages      *clientapi.MessageAPI
	mobilePush          *mobilepushapp.Service
	clientPush          *clientapi.PushAPI
	searches            *searchapp.Service
	clientSearch        *clientapi.SearchAPI
	reports             *reportapp.Service
	clientReports       *clientapi.ReportAPI
	adminReports        *adminapi.ReportAPI
	userBlocks          *userblockapp.Service
	clientUserBlocks    *clientapi.UserBlockAPI
	settings            *settingsapp.Service
	clientInfo          *clientapi.InfoAPI
	adminSettings       *adminapi.SettingsAPI
	adminPasswordLogin  *adminapi.PasswordLoginSettingsAPI
	adminEmailLogin     *adminapi.EmailLoginSettingsAPI
	projects            *projectapp.Service
	clientProjects      *clientapi.ProjectAPI
	documents           *documentapp.Service
	clientDocuments     *clientapi.DocumentAPI
	entityCards         entitycardapp.Resolver
	entitySync          *entitysync.Service
	tasks               *taskapp.Service
	clientTasks         *clientapi.TaskAPI
	appConnections      *appconnection.Manager
	realtime            *realtime.ConnectionPool
	asrRealtimeURL      string

	afterUserMessageCommit func(store.Message)
}

func NewRouter(db *gorm.DB, cfg config.Config) *echo.Echo {
	return NewRouterWithRealtimeOptions(db, cfg, realtime.Options{})
}

func NewRouterWithRealtimeOptions(db *gorm.DB, cfg config.Config, realtimeOptions realtime.Options) *echo.Echo {
	router, _ := newRouter(db, cfg, realtimeOptions, nil)
	return router
}

// The returned function must be called after HTTP shutdown and cancellation of
// ctx, so buffered activity is persisted before the process exits.
func NewRouterWithTaskReminderWorker(ctx context.Context, db *gorm.DB, cfg config.Config) (*echo.Echo, func(context.Context) error) {
	router, accounts := newRouter(db, cfg, realtime.Options{}, ctx)
	activityDone := make(chan struct{})
	go func() {
		defer close(activityDone)
		accounts.RunActivityWorker(ctx)
	}()
	return router, func(shutdownCtx context.Context) error {
		select {
		case <-activityDone:
			return accounts.CloseActivity(shutdownCtx)
		case <-shutdownCtx.Done():
			return shutdownCtx.Err()
		}
	}
}

func newRouter(db *gorm.DB, cfg config.Config, realtimeOptions realtime.Options, workerContext context.Context) (*echo.Echo, *account.Service) {
	if err := requireUISchema(db, cfg.UIMessages); err != nil {
		panic(err)
	}
	if err := store.InstallUserNicknamePolicy(db); err != nil {
		panic(err)
	}
	if err := store.InstallClientEntityChanges(db); err != nil {
		panic(err)
	}
	server := &Server{
		db:             db,
		cfg:            cfg,
		asrRealtimeURL: defaultASRModelRealtimeURL,
	}
	realtimeOptions.RecordUserPong = server.recordUserPong
	server.realtime = realtime.NewConnectionPool(realtimeOptions)
	storage := filestorage.New(cfg.Storage)
	if blobs, ok := storage.(groupavatar.Storage); ok && workerContext != nil {
		go groupavatar.New(db, blobs).Run(workerContext)
	}
	server.files = fileapp.NewService(fileapp.Dependencies{
		DB:                       db,
		Storage:                  storage,
		MessageAccess:            messageapp.NewService(messageapp.Dependencies{DB: db}),
		TemporaryExpireDays:      cfg.Storage.Lifecycle.TemporaryExpireDays,
		LargeTemporaryExpireDays: cfg.Storage.Lifecycle.LargeTemporaryExpireDays,
	})
	server.clientFiles = clientapi.NewFileAPI(server.files)
	server.adminAuth = adminauth.NewService(adminauth.Dependencies{DB: db, Password: cfg.Admin.Password})
	server.adminAuthAPI = adminapi.NewAuthAPI(server.adminAuth, server.adminAuth)
	server.appConnections = appconnection.NewManager(appconnection.Options{
		RequestHandler:     server.handleAppRequest,
		RevalidateResponse: server.revalidateUIResponse,
	})
	server.apps = appapp.NewService(appapp.Dependencies{
		DB: db, Apps: cfg.Apps, Files: server.files, Connections: server.appConnections,
	})
	server.adminApps = adminapi.NewAppAPI(server.apps)
	server.clientApps = clientapi.NewAppAPI(server.apps)
	server.settings = settingsapp.NewService(settingsapp.Dependencies{DB: db, Notifications: server, DocumentDefaults: cfg.MagicDoc, MeetingDefaults: config.MagicMeetConfig{PublicURL: cfg.MagicMeet.PublicURL, Enabled: cfg.RTC.Enabled}})
	server.adminSettings = adminapi.NewSettingsAPI(server.settings)
	server.adminPasswordLogin = adminapi.NewPasswordLoginSettingsAPI(server.settings)
	server.accounts = account.NewService(account.Dependencies{
		DB:                   db,
		Files:                server.files,
		PasswordLoginPolicy:  server.settings,
		UserNicknamePolicy:   server.settings,
		ProfileNotifications: server,
	})
	server.clientAccounts = clientapi.NewAccountAPI(
		server.accounts,
		server.accounts,
		func(c echo.Context, session account.AuthenticatedSession) {
			c.Set(currentUserContextKey, legacyUserFromAccount(session.Account))
		},
	)
	deactivation := accountdeactivation.NewService(accountdeactivation.Dependencies{
		DB: db, Settings: server.settings, Mailer: mailinfra.NewSMTPMailer(),
		Secret: cfg.Apps.AIAssistantSecret, Presence: server.realtime,
		InvalidateProfile: server.accounts.InvalidateProfile,
	})
	clientDeactivation := clientapi.NewAccountDeactivationAPI(deactivation)
	emailAuth := emailauth.NewService(emailauth.Dependencies{
		Accounts: server.accounts, Settings: server.settings, Mailer: mailinfra.NewSMTPMailer(),
		ClientOrigin: cfg.Server.ClientOrigin(),
	})
	server.clientEmailAuth = clientapi.NewEmailAuthAPI(emailAuth)
	server.adminEmailLogin = adminapi.NewEmailLoginSettingsAPI(server.settings, emailAuth)
	server.clientInfo = clientapi.NewInfoAPI(server.settings, server.accounts)
	server.projects = projectapp.NewService(projectapp.Dependencies{
		DB:             db,
		Files:          server.files,
		NicknamePolicy: server.settings,
	})
	server.clientProjects = clientapi.NewProjectAPI(server.projects)
	office := documentapp.NewExternalDocumentService(db, cfg.MagicDoc, filestorage.NewPrivate(cfg.Storage))
	server.documents = documentapp.NewService(documentapp.Dependencies{DB: db, Provider: office})
	resolveOffice := func(ctx context.Context) (*documentapp.ExternalDocumentService, error) {
		current, err := server.settings.DocumentConfig(ctx)
		if err != nil {
			return nil, err
		}
		return documentapp.NewExternalDocumentService(db, current, filestorage.NewPrivate(cfg.Storage)), nil
	}
	officeAPI := clientapi.NewDocumentWorkspaceAPI(office, resolveOffice)
	server.clientDocuments = clientapi.NewDocumentAPI(server.documents, func(ctx context.Context) (documentapp.ClientService, error) {
		current, err := resolveOffice(ctx)
		if err != nil {
			return nil, err
		}
		return documentapp.NewService(documentapp.Dependencies{DB: db, Provider: current}), nil
	})
	server.entityCards = entitycardapp.NewService(entitycardapp.Dependencies{
		DB: db, Projects: server.projects,
	})
	directMessaging := directmessagepolicy.New()
	server.conversations = conversationapp.NewService(conversationapp.Dependencies{
		AppEvents:       server,
		DB:              db,
		Apps:            cfg.Apps,
		Files:           server.files,
		Projects:        server.projects,
		Notifications:   server,
		DirectMessaging: directMessaging,
		NicknamePolicy:  server.settings,
	})
	server.clientConversations = clientapi.NewConversationAPI(server.conversations, server.projects)
	server.reports = reportapp.NewService(reportapp.Dependencies{DB: db})
	server.clientReports = clientapi.NewReportAPI(server.reports)
	server.adminReports = adminapi.NewReportAPI(server.reports)
	server.userBlocks = userblockapp.NewService(userblockapp.Dependencies{DB: db})
	server.clientUserBlocks = clientapi.NewUserBlockAPI(server.userBlocks)
	server.tasks = taskapp.NewService(taskapp.Dependencies{
		DB:            db,
		Notifications: server,
	})
	server.clientTasks = clientapi.NewTaskAPI(server.tasks)
	server.dashboard = dashboard.NewService(dashboard.Dependencies{
		DB: db, Presence: server.realtime,
	})
	server.adminDashboard = adminapi.NewDashboardAPI(server.dashboard)
	server.userManagement = usermanagement.NewService(usermanagement.Dependencies{
		DB: db, Presence: server.realtime, AppConnections: server.appConnections, ProfileNotifications: server, NicknamePolicy: server.settings,
	})
	server.adminUsers = adminapi.NewUserAPI(server.userManagement)
	server.identityProviders = identityprovider.NewService(identityprovider.Dependencies{DB: db})
	server.adminProviders = adminapi.NewIdentityProviderAPI(server.identityProviders, cfg.Server.ClientOrigin())
	server.externalAuth = externalauthapp.NewService(externalauthapp.Dependencies{
		DB: db, Providers: server.identityProviders, OAuth: externalauthinfra.NewOAuth(),
		InvalidateProfile: server.accounts.InvalidateProfile,
	})
	server.clientExternalAuth = clientapi.NewExternalAuthAPI(server.externalAuth, cfg.Server.ClientOrigin())
	server.contacts = contactapp.NewService(contactapp.Dependencies{
		DB: db, Apps: cfg.Apps, UserPresence: server.realtime, AppPresence: server.appConnections,
		NicknamePolicy: server.settings,
	})
	server.clientContacts = clientapi.NewContactAPI(server.contacts)
	server.entitySync = entitysync.NewService(entitysync.Dependencies{
		DB: db, UserPresence: server.realtime, AppPresence: server.appConnections,
	})
	stickers := sticker.NewService(db, server.files, storage)
	if workerContext != nil && storage != nil {
		go stickers.BackfillThumbnails(workerContext)
	}
	server.messageContents = messagecontentapp.NewService(messagecontentapp.Dependencies{
		StickerName: stickers.Name,
		EntityCards: server.entityCards,
		FetchLinkTitle: func(ctx context.Context, linkURL string) (string, error) {
			return fetchLinkPreviewTitle(ctx, linkURL)
		},
	})
	server.messages = messageapp.NewService(messageapp.Dependencies{
		DB: db, Bodies: server.messageContents,
		ForwardBodies: server.messageContents, Files: server.files,
		TaskNotificationBodies: server.messageContents, Apps: cfg.Apps,
		TaskReminderBodies: server.messageContents,
		Notifications:      server, ReactionNotifications: server,
		AppEvents: server,
		AfterUserMessageCommit: func(message messageapp.Message) {
			if server.afterUserMessageCommit != nil {
				server.afterUserMessageCommit(legacyStoredMessage(message))
			}
		},
		DirectMessaging: directMessaging,
	})
	server.clientMessages = clientapi.NewMessageAPI(server.messages, server.files)
	var pushCipher *mobilepushapp.TokenCipher
	var pushGateway mobilepushapp.GatewayClient
	if cfg.Push.Enabled {
		var err error
		pushCipher, err = mobilepushapp.NewTokenCipher(cfg.Push.CredentialEncryptionKey)
		if err != nil {
			panic(err)
		}
		pushGateway = mobilepushapp.NewGatewayClient(cfg.Push.ServerKey)
	}
	var mobilePushErr error
	server.mobilePush, mobilePushErr = mobilepushapp.NewService(mobilepushapp.Dependencies{
		// Drain trusted notification intents even when the client entry is hidden.
		DB: db, Cipher: pushCipher, Gateway: pushGateway, Enabled: cfg.Push.Enabled, RTCEnabled: true, RTCMaxDeliveries: cfg.RTC.MaxNotificationDeliveries,
	})
	if mobilePushErr != nil {
		panic(mobilePushErr)
	}
	server.clientPush = clientapi.NewPushAPI(server.mobilePush)
	server.searches = searchapp.NewService(searchapp.Dependencies{
		Backend:       searchinfra.NewPostgresMessageBackend(db),
		Conversations: server.conversations,
		Messages:      server.messages,
	})
	server.clientSearch = clientapi.NewSearchAPI(server.searches)

	router := echo.New()
	router.HideBanner = true
	router.HidePort = true
	oidcManager := oidcprovider.NewManager(db, cfg.Server.ClientOrigin())
	oidcapi.RegisterManaged(router, oidcManager, server.accounts, oidcprovider.IntegrationDependencies{
		OpenDirect: func(ctx context.Context, tx *gorm.DB, actor, target string) (string, error) {
			service := conversationapp.NewService(conversationapp.Dependencies{DB: tx, DirectMessaging: directMessaging})
			opened, err := service.CreateDirect(ctx, conversationapp.CreateDirectCommand{Actor: conversationapp.Actor{ID: actor}, UserID: target})
			if err != nil {
				switch conversationapp.ErrorCodeOf(err) {
				case conversationapp.CodeInvalidRequest, conversationapp.CodeForbidden, conversationapp.CodeDirectMessageUnavailable:
					return "", &messageapp.Error{Code: messageapp.CodeForbidden, Message: "目标用户不可用", Cause: err}
				}
			}
			return opened.Conversation.ID, err
		},
		ReceiveEvent: func(ctx context.Context, tx *gorm.DB, client string, raw json.RawMessage) error {
			var event contracts.Event
			decoder := json.NewDecoder(bytes.NewReader(raw))
			decoder.DisallowUnknownFields()
			if err := decoder.Decode(&event); err != nil {
				return err
			}
			if event.IntegrationID != client {
				return errors.New("event client mismatch")
			}
			receiver := rtcintegration.EventReceiver{DB: tx, IntegrationID: client, WriteMessage: server.messages.CreateIntegrationNotification}
			err := receiver.Receive(ctx, event)
			if err != nil {
				server.db.Logger.Warn(ctx, "notification event receive: %v", err)
			}
			return err
		},
		SendNotification: func(ctx context.Context, tx *gorm.DB, cmd oidcprovider.NotificationCommand) (oidcprovider.NotificationResult, func(), error) {
			var body struct{ Title string }
			if err := json.Unmarshal(cmd.Body, &body); err != nil {
				return oidcprovider.NotificationResult{}, nil, err
			}
			result, publish, err := server.messages.CreateIntegrationNotification(ctx, tx, messageapp.IntegrationNotificationCommand{
				ClientID: cmd.ClientID, ActorID: cmd.ActorID, Body: cmd.Body, ClientMessageID: cmd.IdempotencyKey, ConversationID: cmd.ConversationID, TargetUserID: cmd.TargetUserID,
				Finalize: notificationFinalizer(cmd, body.Title),
			})
			return oidcprovider.NotificationResult{MessageID: result.Message.ID, ConversationID: result.Message.ConversationID, Created: result.Created}, publish, err
		},
	})
	if workerContext != nil {
		go oidcManager.RunWorker(workerContext)
		if err := server.startNotificationEvents(workerContext); err != nil {
			panic(err)
		}
	}

	router.GET("/healthz", func(c echo.Context) error {
		return success(c, http.StatusOK, map[string]any{"status": "ok"})
	})
	router.GET("/metrics", server.mobilePushMetrics)
	if docsDir, ok := findAPIDocsDir(); ok {
		router.Static("/api-docs", docsDir)
		router.GET("/swagger/*", echoSwagger.EchoWrapHandler(echoSwagger.URL("/api-docs/swagger.json")))
	}
	server.adminAuthAPI.RegisterPublicRoutes(router)
	server.clientAccounts.RegisterPublicRoutes(router)
	server.clientEmailAuth.RegisterPublicRoutes(router)
	server.clientExternalAuth.RegisterPublicRoutes(router)
	server.clientInfo.RegisterPublicRoutes(router)
	router.GET("/api/app/ws", server.appWebSocket)

	client := router.Group("/api/client", server.clientAccounts.RequireSession, uiClientGate(cfg.UIMessages.Enabled))
	server.clientAccounts.RegisterProtectedRoutes(client)
	clientDeactivation.RegisterRoutes(client)
	server.clientApps.RegisterRoutes(client)
	server.clientFiles.RegisterRoutes(client)
	clientapi.NewStickerAPI(stickers).RegisterRoutes(client)
	server.clientProjects.RegisterRoutes(client)
	clientapi.RegisterStandaloneDocuments(client, server.settings, cfg.Server.ClientOrigin(), oidcManager)
	server.clientDocuments.RegisterRoutes(client)
	officeAPI.RegisterRoutes(client)
	server.clientTasks.RegisterRoutes(client)
	server.clientConversations.RegisterRoutes(client)
	server.clientReports.RegisterRoutes(client)
	server.clientUserBlocks.RegisterRoutes(client)
	server.clientContacts.RegisterRoutes(client)
	clientapi.NewEntitySyncAPI(server.entitySync).RegisterRoutes(client)
	server.clientMessages.RegisterRoutes(client)
	server.clientPush.RegisterRoutes(client)
	clientapi.RegisterRTCLaunch(client, server.settings, cfg.Server.ClientOrigin())
	server.clientSearch.RegisterRoutes(client)
	client.GET("/ws", server.clientWebSocket)
	client.GET("/v2/ws", server.clientWebSocketV2)
	clientapi.RegisterSyncRoutes(client.Group("/v2"), &clientsync.Service{DB: db, Conversations: server.conversations, RetentionWeeks: cfg.ConversationEvents.RetentionWeeks}, server.entitySync, cfg.Apps.AIAssistantSecret)
	client.GET("/asr/realtime", server.clientASRWebSocket)

	admin := router.Group("/api/admin", server.adminAuthAPI.RequireSession)
	server.adminSettings.RegisterRoutes(admin)
	adminapi.RegisterModuleSettings(admin, server.settings)
	adminapi.NewOIDCAPI(oidcManager, cfg.Server.AdminOrigin()).RegisterRoutes(admin)
	server.adminPasswordLogin.RegisterRoutes(admin)
	server.adminEmailLogin.RegisterRoutes(admin)
	server.adminDashboard.RegisterRoutes(admin)
	server.adminApps.RegisterRoutes(admin)
	server.adminUsers.RegisterRoutes(admin)
	server.adminReports.RegisterRoutes(admin)
	server.adminProviders.RegisterRoutes(admin)
	if workerContext != nil {
		go server.files.RunUICleanup(workerContext)
		go server.runEntityChangeWorker(workerContext)
		go server.tasks.RunReminderWorker(workerContext)
		go server.mobilePush.RunWorker(workerContext)

	}
	return router, server.accounts
}

func legacyUserFromAccount(value account.Account) store.User {
	var phone *string
	if value.Phone != "" {
		phoneValue := value.Phone
		phone = &phoneValue
	}
	return store.User{
		ID:           value.ID,
		Email:        value.Email,
		Name:         value.Name,
		Nickname:     value.Nickname,
		Phone:        phone,
		Avatar:       value.Avatar,
		Status:       value.Status,
		LastOnlineAt: value.LastOnlineAt,
		CreatedAt:    value.CreatedAt,
		UpdatedAt:    value.UpdatedAt,
	}
}

func (s *Server) messageContentService() *messagecontentapp.Service {
	if s.messageContents != nil {
		return s.messageContents
	}
	return messagecontentapp.NewService(messagecontentapp.Dependencies{
		EntityCards: s.entityCards,
		FetchLinkTitle: func(ctx context.Context, linkURL string) (string, error) {
			return fetchLinkPreviewTitle(ctx, linkURL)
		},
	})
}

func findAPIDocsDir() (string, bool) {
	return findDirContaining("api-docs", "swagger.json")
}

func findDirContaining(relativeDir string, requiredFile string) (string, bool) {
	dir, err := os.Getwd()
	if err != nil {
		return "", false
	}

	for {
		candidate := filepath.Join(dir, relativeDir)
		statPath := candidate
		if requiredFile != "" {
			statPath = filepath.Join(candidate, requiredFile)
		}
		if _, err := os.Stat(statPath); err == nil {
			return candidate, true
		}

		parent := filepath.Dir(dir)
		if parent == dir {
			return "", false
		}
		dir = parent
	}
}

func notificationFinalizer(cmd oidcprovider.NotificationCommand, title string) messageapp.FinalizeBody {
	if cmd.MessageType != "" && cmd.MessageType != "document" {
		return nil
	}
	return messageapp.FinalizeDocumentNotification(title)
}
