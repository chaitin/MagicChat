// document-migrate freezes, exports, imports and finalizes legacy documents.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"syscall"

	"app/internal/config"
	"app/internal/documentmigration"
	"app/internal/infrastructure/filestorage"
	"app/internal/store"
	"gorm.io/gorm"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
func run() error {
	if len(os.Args) < 2 {
		return errors.New("usage: document-migrate freeze|export|check|import|verify|finalize|abort --package DIR --instance UUID --converter PATH [--project UUID] [--admin-url URL] [--stage] --maintenance-confirmed")
	}
	command := os.Args[1]
	flags := flag.NewFlagSet(command, flag.ContinueOnError)
	resourceAssets := flags.String("resource-assets", "", "private JSON map of external resource URLs to file references (or legacy Base64), MIME and SHA-256; reuse for export/import/finalize")
	root := flags.String("package", "", "package directory")
	instance := flags.String("instance", "", "permanent source instance UUID")
	project := flags.String("project", "", "optional project UUID (use the same selection for import)")
	converter := flags.String("converter", "", "absolute path to tools/document-migration/dist/migrate-cli.js")
	target := flags.String("admin-url", "", "MagicDoc admin origin")
	maintenance := flags.Bool("maintenance-confirmed", false, "source editors and callbacks are stopped and flushed")
	targetMaintenance := flags.Bool("target-maintenance-confirmed", false, "target write and required read isolation is externally enforced")
	permissions := flags.Bool("permissions-confirmed", false, "ordinary-user owner/member/nonmember access has been accepted")
	stage := flags.Bool("stage", false, "stage supported resources without publishing group grants")
	if err := flags.Parse(os.Args[2:]); err != nil {
		return err
	}
	if flags.NArg() != 0 || *root == "" || *converter == "" {
		return errors.New("package and converter are required; unexpected positional arguments are rejected")
	}
	if command != "export" && command != "check" && command != "import" && command != "verify" && command != "freeze" && command != "finalize" && command != "abort" {
		return errors.New("unknown command")
	}
	if (command == "import" || command == "finalize" || command == "abort") && !*targetMaintenance {
		return errors.New("this operation requires --target-maintenance-confirmed; isolate target user writes and reads before creating resources")
	}

	if command == "abort" && *project == "" {
		return errors.New("abort requires an explicit --project UUID")
	}
	if command == "finalize" && (!*permissions || *stage || *target == "") {
		return errors.New("finalize requires --permissions-confirmed, --admin-url and target maintenance")
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	invoke := func(source string) error {
		args := []string{*converter, command, "--package", *root}
		if source != "" {
			args = append(args, "--source", source)
		}
		if *target != "" {
			args = append(args, "--admin-url", *target)
		}
		if *stage {
			args = append(args, "--stage")
		}
		child := exec.CommandContext(ctx, "node", args...)
		child.Stdout = os.Stdout
		child.Stderr = os.Stderr
		return child.Run()
	}
	if command == "check" || command == "verify" {
		return invoke("")
	}
	if !*maintenance || *instance == "" {
		return errors.New("source operations require --instance and --maintenance-confirmed; stop editors and drain pending saves first")
	}
	cfg, err := config.LoadDocumentMigration()
	if err != nil {
		return fmt.Errorf("load server environment: %w", err)
	}
	db, err := store.OpenPostgres(cfg.Database.DSN)
	if err != nil {
		return errors.New("cannot connect to source PostgreSQL")
	}
	sqlDB, err := db.DB()
	if err != nil {
		return err
	}
	defer sqlDB.Close()
	// Global locks are deliberate: legacy write paths do not yet implement a
	// per-project migration fence. Lock before reading, retain until child exits.
	var completion any
	err = db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := documentmigration.LockSource(tx); err != nil {
			return err
		}
		if command == "abort" {
			bytes, err := os.ReadFile(filepath.Join(*root, "registry.json"))
			if err != nil && !errors.Is(err, os.ErrNotExist) {
				return err
			}
			if err == nil {
				var registry struct {
					Instance string            `json:"instance"`
					Status   string            `json:"status"`
					Grants   map[string]string `json:"grants"`
				}
				if err := json.Unmarshal(bytes, &registry); err != nil {
					return err
				}
				if registry.Instance != *instance || registry.Status == "imported" || len(registry.Grants) > 0 {
					return errors.New("cannot abort an imported or permission-published package")
				}
			}
			var projects []string
			query := tx.Table("document_migration_projects").Where("source_instance = ? AND status = 'frozen'", *instance)
			if *project != "" {
				query = query.Where("project_id = ?", *project)
			}
			if err := query.Order("project_id").Pluck("project_id", &projects).Error; err != nil {
				return err
			}
			if err := documentmigration.Abort(tx, *instance, projects); err != nil {
				return err
			}
			completion = map[string]any{"status": "aborted", "projects": projects, "target_isolation_still_required": true}
			return nil
		}

		if command == "freeze" {
			var projects []string
			query := tx.Table("projects").Where("deleted_at IS NULL")
			if *project != "" {
				query = query.Where("id = ?", *project)
			}
			if err := query.Order("id").Pluck("id", &projects).Error; err != nil {
				return err
			}
			if err := documentmigration.Freeze(tx, *instance, projects); err != nil {
				return err
			}
			completion = map[string]any{"status": "frozen", "projects": projects}
			return nil
		}
		directory, err := os.MkdirTemp("", "magicchat-document-source-")
		if err != nil {
			return err
		}
		defer os.RemoveAll(directory)
		var packaged documentmigration.Source
		legacy := false
		if command == "import" || command == "finalize" {
			raw, err := os.ReadFile(filepath.Join(*root, "source.json"))
			if err != nil {
				return err
			}
			if err := json.Unmarshal(raw, &packaged); err != nil {
				return err
			}
			legacy = packaged.BinaryStorage == ""
			if !legacy && packaged.BinaryStorage != "files-v1" {
				return errors.New("unsupported binary storage")
			}
		}
		var source documentmigration.Source
		if legacy {
			source, err = documentmigration.Snapshot(ctx, tx, filestorage.NewPrivate(cfg.Storage), *instance, *project)
		} else {
			source, err = documentmigration.SnapshotFiles(ctx, tx, filestorage.NewPrivate(cfg.Storage), *instance, *project, directory)
		}
		if err != nil {
			return err
		}
		path := filepath.Join(directory, "source.json")
		bytes, err := documentmigration.MarshalSource(source)
		if err != nil {
			return err
		}
		if err := os.WriteFile(path, bytes, 0600); err != nil {
			return err
		}
		inspect := exec.CommandContext(ctx, "node", *converter, "resource-ids", "--package", *root, "--source", path)
		inspect.Stderr = os.Stderr
		output, err := inspect.Output()
		if err != nil {
			return errors.New("cannot inspect frozen source resource references")
		}
		var resourceIDs []string
		if err := json.Unmarshal(output, &resourceIDs); err != nil {
			return err
		}
		var hydrateErr error
		if legacy {
			hydrateErr = documentmigration.HydrateResources(ctx, tx, filestorage.NewPrivate(cfg.Storage), &source, resourceIDs)
		} else {
			hydrateErr = documentmigration.HydrateResourceFiles(ctx, tx, filestorage.NewPrivate(cfg.Storage), &source, resourceIDs, directory)
		}
		if err := hydrateErr; err != nil {
			return err
		}
		if *resourceAssets != "" {
			file, err := os.Open(*resourceAssets)
			if err != nil {
				return err
			}
			var assets map[string]documentmigration.Asset
			var readErr error
			if legacy {
				assets, readErr = documentmigration.ReadExternalAssets(file)
			} else {
				assets, readErr = documentmigration.ReadExternalAssetFiles(file, filepath.Dir(*resourceAssets), directory)
			}
			file.Close()
			if readErr != nil {
				return readErr
			}
			for url, asset := range assets {
				source.Assets[url] = asset
			}
		}
		if legacy {
			if err := documentmigration.RestorePackagedImageEncoding(&source, packaged); err != nil {
				return err
			}
		}
		bytes, err = documentmigration.MarshalSource(source)
		if err != nil {
			return err
		}
		if err := os.WriteFile(path, bytes, 0600); err != nil {
			return err
		}
		if command == "finalize" {
			// Node checks all source identities, the imported receipt and current
			// target content. Finalize itself never writes the target.
			child := exec.CommandContext(ctx, "node", *converter, "finalize-check", "--package", *root, "--source", path, "--admin-url", *target)
			child.Stderr = os.Stderr
			output, err := child.Output()
			if err != nil {
				return errors.New("finalize checks failed; source remains frozen")
			}
			var receipt struct {
				Target    string   `json:"target"`
				SourceSHA string   `json:"source_sha256"`
				Projects  []string `json:"projects"`
			}
			if err := json.Unmarshal(output, &receipt); err != nil {
				return err
			}
			expected := make(map[string]bool)
			for _, p := range source.Projects {
				expected[p.ID] = true
			}
			if len(expected) != len(receipt.Projects) {
				return errors.New("finalize receipt project mismatch")
			}
			for _, id := range receipt.Projects {
				if !expected[id] {
					return errors.New("unknown finalize project")
				}
				delete(expected, id)
			}
			if len(expected) != 0 {
				return errors.New("duplicate finalize project")
			}
			if err := documentmigration.Complete(tx, *instance, receipt.Target, receipt.SourceSHA, receipt.Projects); err != nil {
				return err
			}
			completion = map[string]any{"status": "completed", "projects": receipt.Projects, "source_writes_disabled": true}
			return nil
		}
		if command == "import" {
			projects := make([]string, 0, len(source.Projects))
			for _, p := range source.Projects {
				projects = append(projects, p.ID)
			}
			// Validate the local package and normalize its target without making
			// remote requests. A new package directory must not bypass a completed
			// project's persisted destination/source receipt.
			child := exec.CommandContext(ctx, "node", *converter, "import-check", "--package", *root, "--source", path, "--admin-url", *target)
			child.Stderr = os.Stderr
			output, err := child.Output()
			if err != nil {
				return errors.New("import receipt checks failed before target writes")
			}
			var receipt struct {
				Target    string   `json:"target"`
				SourceSHA string   `json:"source_sha256"`
				Projects  []string `json:"projects"`
			}
			if err := json.Unmarshal(output, &receipt); err != nil {
				return err
			}
			if len(projects) != len(receipt.Projects) {
				return errors.New("import receipt project mismatch")
			}
			for i, project := range projects {
				if receipt.Projects[i] != project {
					return errors.New("import receipt project mismatch")
				}
			}
			if err := documentmigration.RequireFrozen(tx, *instance, receipt.Target, receipt.SourceSHA, projects); err != nil {
				return err
			}
			if !*stage && len(projects) > 0 {
				// Commit the publication intent independently BEFORE remote calls.
				// The outer transaction still owns the global migration lock.
				// A crash cannot erase this guard and enable an unsafe abort.
				if err := db.Exec("UPDATE document_migration_projects SET publication_started=true,updated_at=now() WHERE project_id IN ? AND source_instance=?", projects, *instance).Error; err != nil {
					return err
				}
			}
		}
		if err := invoke(path); err != nil {
			return err
		}
		// Locks release on return; the externally established maintenance window
		// must remain until source cutover and ordinary-user acceptance.
		return nil
	})
	if err != nil {
		return err
	}
	if completion != nil {
		return json.NewEncoder(os.Stdout).Encode(completion)
	}
	return nil
}
