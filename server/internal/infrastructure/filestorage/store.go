package filestorage

import (
	"context"
	"errors"
	"io"
	"strings"
	"sync"
	"time"

	fileapp "app/internal/application/file"
	"app/internal/config"
	"app/internal/objectstore"
)

type Store struct {
	cfg         config.StorageConfig
	clientMu    sync.Mutex
	objectStore *objectstore.Client
}

type Storage interface {
	fileapp.BlobStorage
	PublicURL(context.Context, string) (string, error)
	ReadSticker(context.Context, string, int64) ([]byte, error)
	DeleteSticker(context.Context, string) error
}

func New(cfg config.StorageConfig) Storage {
	if strings.TrimSpace(cfg.Provider) == "" {
		return nil
	}
	return &Store{cfg: cfg}
}

func (s *Store) PruneGenerated(ctx context.Context, id, current, previous string, before time.Time) error {
	client, err := s.client(ctx)
	if err != nil {
		return err
	}
	return client.PruneGenerated(ctx, id, current, previous, before)
}

func (s *Store) ReadAvatar(ctx context.Context, source string) ([]byte, error) {
	client, err := s.client(ctx)
	if err != nil {
		return nil, err
	}
	return client.ReadAvatar(ctx, source)
}

func (s *Store) PublicURL(ctx context.Context, key string) (string, error) {
	client, err := s.client(ctx)
	if err != nil {
		return "", err
	}
	return client.PublicObjectURL(key)
}

func (s *Store) ReadSticker(ctx context.Context, key string, limit int64) ([]byte, error) {
	client, err := s.client(ctx)
	if err != nil {
		return nil, err
	}
	return client.ReadSticker(ctx, key, limit)
}

func (s *Store) DeleteSticker(ctx context.Context, key string) error {
	client, err := s.client(ctx)
	if err != nil {
		return err
	}
	return client.DeleteSticker(ctx, key)
}

func NewPrivate(cfg config.StorageConfig) *Store { return &Store{cfg: cfg} }

func (s *Store) PutPrivate(ctx context.Context, key string, data []byte) error {
	client, err := s.client(ctx)
	if err != nil {
		return err
	}
	return client.PutPrivateObject(ctx, key, data)
}

func (s *Store) GetPrivate(ctx context.Context, key string) (io.ReadCloser, error) {
	client, err := s.client(ctx)
	if err != nil {
		return nil, err
	}
	return client.GetPrivateObject(ctx, key)
}

func (s *Store) PutPublic(ctx context.Context, objectKey string, content io.Reader, sizeBytes int64, contentType string) (string, error) {
	client, err := s.client(ctx)
	if err != nil {
		return "", err
	}
	url, err := client.PublicObjectURL(objectKey)
	if err != nil {
		return "", err
	}
	if err := client.PutPublicObject(ctx, objectKey, content, sizeBytes, contentType); err != nil {
		return "", err
	}
	return url, nil
}

func (s *Store) PutTemporary(ctx context.Context, objectKey string, content io.Reader, sizeBytes int64, contentType string) error {
	client, err := s.client(ctx)
	if err != nil {
		return err
	}
	return client.PutTemporaryObject(ctx, objectKey, content, sizeBytes, contentType)
}

func (s *Store) PresignTemporaryReadURL(ctx context.Context, objectKey string, ttl time.Duration) (string, time.Time, error) {
	client, err := s.client(ctx)
	if err != nil {
		return "", time.Time{}, err
	}
	return client.PresignTemporaryReadURL(ctx, objectKey, ttl)
}

func (s *Store) client(ctx context.Context) (*objectstore.Client, error) {
	if s == nil || strings.TrimSpace(s.cfg.Provider) == "" {
		return nil, errors.New("storage is not configured")
	}
	s.clientMu.Lock()
	defer s.clientMu.Unlock()
	if s.objectStore != nil {
		return s.objectStore, nil
	}
	client, err := objectstore.New(ctx, s.cfg)
	if err != nil {
		return nil, err
	}
	s.objectStore = client
	return s.objectStore, nil
}

var _ fileapp.BlobStorage = (*Store)(nil)

// GetTemporary reads frozen document image bytes for offline migration.
func (s *Store) GetTemporary(ctx context.Context, key string) (io.ReadCloser, error) {
	client, err := s.client(ctx)
	if err != nil {
		return nil, err
	}
	return client.GetTemporaryObject(ctx, key)
}

func (s *Store) DeleteTemporary(ctx context.Context, key string) error {
	client, err := s.client(ctx)
	if err != nil {
		return err
	}
	return client.DeleteTemporaryObject(ctx, key)
}
