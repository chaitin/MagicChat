package objectstore

import (
	"context"
	"errors"
	"io"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

var memberAvatarPath = regexp.MustCompile(`/(avatars/(?:users|apps)/[a-zA-Z0-9_-]+/[a-zA-Z0-9_-]+[.]webp)$`)
var generatedFile = regexp.MustCompile("^[0-9a-f]{64}[.]webp$")
var stickerKey = regexp.MustCompile("^stickers/(thumbnails/)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]webp$")

func (c *Client) ReadSticker(ctx context.Context, key string, limit int64) ([]byte, error) {
	if !stickerKey.MatchString(key) || strings.HasPrefix(key, "stickers/thumbnails/") || limit <= 0 {
		return nil, errors.New("invalid sticker source")
	}
	obj, err := c.s3.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String(c.cfg.Buckets.Public), Key: aws.String(key)})
	if err != nil {
		return nil, err
	}
	defer obj.Body.Close()
	data, err := io.ReadAll(io.LimitReader(obj.Body, limit+1))
	if int64(len(data)) > limit {
		return nil, errors.New("sticker exceeds size limit")
	}
	return data, err
}

func (c *Client) DeleteSticker(ctx context.Context, key string) error {
	if !stickerKey.MatchString(key) {
		return errors.New("invalid sticker object key")
	}
	_, err := c.s3.DeleteObject(ctx, &s3.DeleteObjectInput{
		Bucket: aws.String(c.cfg.Buckets.Public), Key: aws.String(key),
	})
	return err
}

// 只处理本群生成目录的一页，始终保留当前图和刚替换的上一张。
func (c *Client) PruneGenerated(ctx context.Context, id, current, previous string, before time.Time) error {
	if id == "" || strings.Contains(id, "/") || current == "" || previous == "" {
		return errors.New("invalid group avatar scope")
	}
	prefix := "avatars/conversations/" + id + "/generated/"
	bucket := aws.String(c.cfg.Buckets.Public)
	page, err := c.s3.ListObjectsV2(ctx, &s3.ListObjectsV2Input{Bucket: bucket, Prefix: aws.String(prefix), MaxKeys: aws.Int32(64)})
	if err != nil {
		return err
	}
	for _, object := range page.Contents {
		key := aws.ToString(object.Key)
		name, ok := strings.CutPrefix(key, prefix)
		if !ok || !generatedFile.MatchString(name) || object.LastModified == nil || !object.LastModified.Before(before) || strings.HasSuffix(current, "/"+key) || strings.HasSuffix(previous, "/"+key) {
			continue
		}
		if _, err := c.s3.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: bucket, Key: object.Key, IfMatch: object.ETag}); err != nil {
			return err
		}
	}
	return nil
}

// Only read objects owned by this public bucket, never fetch a profile URL directly.
func (c *Client) ReadAvatar(ctx context.Context, source string) ([]byte, error) {
	match := memberAvatarPath.FindStringSubmatch(source)
	if match == nil {
		return nil, nil
	}
	expected, err := c.PublicObjectURL(match[1])
	if err != nil || expected != source {
		return nil, err
	}
	obj, err := c.s3.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String(c.cfg.Buckets.Public), Key: aws.String(match[1])})
	if err != nil && isAPIErrorCode(err, "NoSuchKey", "NotFound", "404") {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer obj.Body.Close()
	return io.ReadAll(io.LimitReader(obj.Body, 5<<20))
}

func (c *Client) PutPublicObject(ctx context.Context, key string, body io.Reader, sizeBytes int64, contentType string) error {
	key = strings.Trim(strings.TrimSpace(key), "/")
	if key == "" {
		return errors.New("public object key is required")
	}
	if sizeBytes < 0 {
		return errors.New("public object size must be non-negative")
	}

	input := &s3.PutObjectInput{
		Bucket:        aws.String(c.cfg.Buckets.Public),
		Key:           aws.String(key),
		Body:          body,
		CacheControl:  aws.String("public, max-age=31536000, immutable"),
		ContentLength: aws.Int64(sizeBytes),
	}
	if contentType = strings.TrimSpace(contentType); contentType != "" {
		input.ContentType = aws.String(contentType)
	}

	_, err := c.s3.PutObject(ctx, input)
	return err
}

func (c *Client) PublicObjectURL(key string) (string, error) {
	key = strings.Trim(strings.TrimSpace(key), "/")
	if key == "" {
		return "", errors.New("public object key is required")
	}
	if strings.TrimSpace(c.cfg.AssetHostnames.Public) == "" {
		return "", errors.New("public assets hostname is required")
	}
	if strings.TrimSpace(c.cfg.Buckets.Public) == "" {
		return "", errors.New("public bucket is required")
	}

	path := "/" + key
	if c.cfg.ForcePathStyle {
		path = "/" + strings.Trim(strings.TrimSpace(c.cfg.Buckets.Public), "/") + path
	}

	return (&url.URL{
		Scheme: "https",
		Host:   strings.TrimSpace(c.cfg.AssetHostnames.Public),
		Path:   path,
	}).String(), nil
}
