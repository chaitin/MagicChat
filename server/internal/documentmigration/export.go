// Package documentmigration reads legacy documents without changing their source.
package documentmigration

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sort"

	"app/internal/store"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

type BlobReader interface {
	GetPrivate(context.Context, string) (io.ReadCloser, error)
}
type Project struct {
	ID       string   `json:"id"`
	Title    string   `json:"title"`
	Owner    string   `json:"owner_sub"`
	Personal bool     `json:"personal"`
	Groups   []string `json:"groups"`
}
type Remote struct {
	Service string `json:"service"`
	Key     string `json:"key"`
}
type Document struct {
	Binary    *BinaryFile `json:"binary,omitempty"`
	ID        string      `json:"id"`
	ProjectID string      `json:"project_id"`
	ParentID  *string     `json:"parent_id"`
	Kind      string      `json:"kind"`
	Title     string      `json:"title"`
	Creator   string      `json:"creator_sub"`
	Type      string      `json:"document_type"`
	Engine    string      `json:"engine"`
	State     string      `json:"state,omitempty"`
	SHA       string      `json:"source_state_sha256,omitempty"`
	Markdown  *string     `json:"markdown,omitempty"`
	File      []byte      `json:"file,omitempty"`
	Format    string      `json:"format,omitempty"`
	Remote    *Remote     `json:"remote,omitempty"`
	Blockers  []string    `json:"blockers"`
}
type Source struct {
	BinaryStorage string           `json:"binary_storage,omitempty"`
	Version       int              `json:"version"`
	Instance      string           `json:"instance"`
	Projects      []Project        `json:"projects"`
	Documents     []Document       `json:"documents"`
	Evidence      any              `json:"evidence"`
	Assets        map[string]Asset `json:"assets,omitempty"`
}

func sum(b []byte) string { h := sha256.Sum256(b); return hex.EncodeToString(h[:]) }

// Snapshot must run inside the source table-lock transaction. Original rows are
// included as evidence so subsequent source checks catch content and ACL changes.
func Snapshot(ctx context.Context, tx *gorm.DB, blobs BlobReader, instance, projectID string) (Source, error) {
	return snapshot(ctx, tx, blobs, instance, projectID, "")
}
func SnapshotFiles(ctx context.Context, tx *gorm.DB, blobs BlobReader, instance, projectID, root string) (Source, error) {
	return snapshot(ctx, tx, blobs, instance, projectID, root)
}
func snapshot(ctx context.Context, tx *gorm.DB, blobs BlobReader, instance, projectID, root string) (Source, error) {
	out := Source{Version: 1, Instance: instance, Projects: []Project{}, Documents: []Document{}}
	if root != "" {
		out.BinaryStorage = "files-v1"
	}
	if parsed, err := uuid.Parse(instance); err != nil || parsed.String() != instance {
		return out, errors.New("instance must be a lowercase UUID")
	}
	var projects []store.Project
	q := tx.Order("id")
	if projectID != "" {
		if _, err := uuid.Parse(projectID); err != nil {
			return out, errors.New("invalid project UUID")
		}
		q = q.Where("id = ?", projectID)
	}
	if err := q.Find(&projects).Error; err != nil {
		return out, err
	}
	if projectID != "" && len(projects) == 0 {
		return out, errors.New("project not found")
	}
	var groups []store.ProjectGroup
	projectIDs := make([]string, 0, len(projects))
	for _, project := range projects {
		projectIDs = append(projectIDs, project.ID)
	}
	// Keep global bindings for reverse-index analysis, even for a selected project.
	var bindings []store.DocumentExternalBinding
	if err := tx.Order("document_id").Find(&bindings).Error; err != nil {
		return out, err
	}
	if err := tx.Where("project_id IN ?", projectIDs).Order("project_id, conversation_id").Find(&groups).Error; err != nil {
		return out, err
	}
	groupIDs := make([]string, 0, len(groups))
	for _, group := range groups {
		groupIDs = append(groupIDs, group.ConversationID)
	}
	var conversations []store.Conversation
	if err := tx.Where("kind = ? AND id IN ?", store.ConversationKindGroup, groupIDs).Order("id").Find(&conversations).Error; err != nil {
		return out, err
	}
	active := map[string]bool{}
	for _, g := range conversations {
		active[g.ID] = g.Status == store.ConversationStatusActive
	}
	var users []store.User
	if err := tx.Select("id", "status").Order("id").Find(&users).Error; err != nil {
		return out, err
	}
	statuses := map[string]bool{}
	for _, u := range users {
		statuses[u.ID] = u.Status == store.UserStatusActive
	}
	evidence := []any{projects, groups, bindings}
	// Only status and ID are needed; never export password hashes or sessions.
	userStatus := map[string]bool{}
	for _, p := range projects {
		target := Project{ID: p.ID, Title: p.Name, Owner: p.OwnerUserID, Personal: p.IsPersonal, Groups: []string{}}
		userStatus[p.OwnerUserID] = statuses[p.OwnerUserID]
		for _, g := range groups {
			if g.ProjectID == p.ID && active[g.ConversationID] {
				target.Groups = append(target.Groups, g.ConversationID)
			}
		}
		sort.Strings(target.Groups)
		out.Projects = append(out.Projects, target)
		var docs []store.Document
		if err := tx.Where("project_id = ?", p.ID).Order("id").Find(&docs).Error; err != nil {
			return out, err
		}
		evidence = append(evidence, docs)
		for _, d := range docs {
			entry := Document{ID: d.ID, ProjectID: p.ID, ParentID: d.ParentID, Kind: d.Kind, Title: d.Title, Creator: d.CreatedByUserID, Blockers: []string{}}
			if d.DocumentType != nil {
				entry.Type = *d.DocumentType
			}
			if d.ContentEngine != nil {
				entry.Engine = *d.ContentEngine
			}
			userStatus[d.CreatedByUserID] = statuses[d.CreatedByUserID]
			if !statuses[p.OwnerUserID] || !statuses[d.CreatedByUserID] {
				entry.Blockers = append(entry.Blockers, "inactive_or_missing_identity")
			}
			for _, b := range bindings {
				if b.DocumentID == d.ID {
					entry.Remote = &Remote{Service: b.ServiceURL, Key: b.RemoteKey}
				}
			}
			if d.Kind == "document" && entry.Remote == nil {
				switch entry.Engine {
				case "yjs":
					var state store.DocumentCollabState
					err := tx.First(&state, "document_id = ?", d.ID).Error
					if errors.Is(err, gorm.ErrRecordNotFound) {
						entry.Blockers = append(entry.Blockers, "missing_yjs_state")
					} else if err != nil {
						return out, err
					} else {
						// JSON encodes []byte as base64, matching the existing converter contract.
						encoded, _ := json.Marshal(state.YDocState)
						_ = json.Unmarshal(encoded, &entry.State)
						entry.SHA = sum(state.YDocState)
						evidence = append(evidence, state)
					}
				case "magicdoc":
					var content store.DocumentOfficeContent
					if err := tx.First(&content, "document_id = ?", d.ID).Error; err != nil {
						return out, fmt.Errorf("office content %s: %w", d.ID, err)
					}
					if content.CurrentSessionID != nil {
						var session store.DocumentOfficeSession
						if err := tx.First(&session, "id = ?", *content.CurrentSessionID).Error; err != nil {
							return out, err
						}
						if session.State != "sealed" {
							entry.Blockers = append(entry.Blockers, "office_session_not_sealed")
						}
						evidence = append(evidence, session)
					}
					var revision store.DocumentOfficeRevision
					if err := tx.First(&revision, "id = ?", content.CurrentRevisionID).Error; err != nil {
						return out, err
					}
					entry.Format = d.FileType
					if root != "" {
						ref, err := readBlobFile(ctx, blobs, revision.ObjectKey, root)
						if err != nil {
							return out, err
						}
						if ref.SHA != revision.SHA256 {
							return out, fmt.Errorf("office checksum mismatch: %s", d.ID)
						}
						entry.Binary = ref
					} else {
						data, err := readBlob(ctx, blobs, revision.ObjectKey)
						if err != nil {
							return out, fmt.Errorf("office object %s: %w", d.ID, err)
						}
						if sum(data) != revision.SHA256 {
							return out, fmt.Errorf("office checksum mismatch: %s", d.ID)
						}
						entry.File = data
					}
					evidence = append(evidence, content, revision)
				default:
					if d.OriginalObjectKey != "" {
						if root != "" {
							ref, err := readBlobFile(ctx, blobs, d.OriginalObjectKey, root)
							if err != nil {
								return out, err
							}
							entry.Binary = ref
						} else {
							data, err := readBlob(ctx, blobs, d.OriginalObjectKey)
							if err != nil {
								return out, fmt.Errorf("original object %s: %w", d.ID, err)
							}
							entry.File = data
						}
						entry.Format = d.OriginalFileType
					} else if entry.Type == "markdown" {
						text := d.InitialMarkdown
						entry.Markdown = &text
					} else {
						entry.Blockers = append(entry.Blockers, "missing_authoritative_source")
					}
				}
			}
			out.Documents = append(out.Documents, entry)
		}
	}
	evidence = append(evidence, userStatus, active)
	out.Evidence = evidence
	return out, nil
}
func readBlob(ctx context.Context, reader BlobReader, key string) ([]byte, error) {
	if reader == nil {
		return nil, errors.New("object storage required")
	}
	stream, err := reader.GetPrivate(ctx, key)
	if err != nil {
		return nil, err
	}
	defer stream.Close()
	const limit = 256 << 20
	data, err := io.ReadAll(io.LimitReader(stream, limit+1))
	if err != nil {
		return nil, err
	}
	if len(data) > limit {
		return nil, errors.New("source object exceeds 256 MiB")
	}
	return data, nil
}
