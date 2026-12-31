package file

import (
	"context"
	"io"
	"time"
)

const (
	DefaultTemporaryExpireDays      = 180
	DefaultLargeTemporaryExpireDays = 180
	LargeTemporaryFileThreshold     = 20 * 1024 * 1024
	MaxResolveBatchSize             = 100
	MaxTemporaryUploadBytes         = 500 * 1024 * 1024
	MaxTemporaryUploadRequestBytes  = MaxTemporaryUploadBytes + 1024*1024
	TemporaryObjectPrefix           = "temporary-files/"
	TemporaryStandardObjectPrefix   = TemporaryObjectPrefix + "standard/"
	TemporaryLargeObjectPrefix      = TemporaryObjectPrefix + "large/"
)

type TemporaryFile struct {
	ID        string
	ObjectKey string
	SizeBytes int64
	CreatedAt time.Time
	ExpiresAt time.Time
}

type PublicFile struct {
	ObjectKey   string
	URL         string
	ContentType string
	SizeBytes   int64
}

type ResolvedTemporaryURL struct {
	FileID    string
	SizeBytes int64
	URL       string
	ExpiresAt time.Time
}

type UploadPublicCommand struct {
	ObjectKey   string
	Content     io.Reader
	ContentType string
	SizeBytes   int64
}

type UploadTemporaryCommand struct {
	UIProtected bool
	Content     io.Reader
	ContentType string
	SizeBytes   int64
}

type BlobStorage interface {
	PutPublic(context.Context, string, io.Reader, int64, string) (string, error)
	PutTemporary(context.Context, string, io.Reader, int64, string) error
	PresignTemporaryReadURL(context.Context, string, time.Duration) (string, time.Time, error)
}

type PublicUploader interface {
	UploadPublic(context.Context, UploadPublicCommand) (PublicFile, error)
}

type MessageAttachmentAccess interface {
	CanReadMessageAttachment(context.Context, string, string, int64) (bool, error)
	CanReadAppMessageAttachment(context.Context, string, string, int64) (bool, error)
}
type UserFileService interface {
	UploadTemporary(context.Context, UploadTemporaryCommand) (TemporaryFile, error)
	ResolveTemporaryURLsForUser(context.Context, string, []string) ([]ResolvedTemporaryURL, error)
}
type ClientService interface {
	UploadTemporary(context.Context, UploadTemporaryCommand) (TemporaryFile, error)
	ResolveTemporaryURL(context.Context, string) (ResolvedTemporaryURL, error)
	ResolveTemporaryURLs(context.Context, []string) ([]ResolvedTemporaryURL, error)
}

type TemporaryFileService interface {
	ClientService
	ValidateTemporaryFiles(context.Context, []string) error
}
