package store

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"app/internal/config"
	"gorm.io/gorm"
)

func EventWeekStart(now time.Time) time.Time {
	d := now.UTC().Truncate(24 * time.Hour)
	return d.AddDate(0, 0, -(int(d.Weekday())+6)%7)
}

func EventCutoff(now time.Time, weeks int32) time.Time {
	if weeks == 0 {
		weeks = 20
	}
	return EventWeekStart(now).AddDate(0, 0, -7*(int(weeks)-1))
}

const eventPartitionLayout = "conversation_events_2006_01_02"

// Only the current partition is a startup requirement. In particular, a
// blocked DETACH must not roll back a newly created write partition.
func MaintainEventPartitions(ctx context.Context, db *gorm.DB, cfg config.ConversationEventsConfig, now time.Time) error {
	if db.Dialector.Name() != "postgres" {
		return nil
	}
	future := int(cfg.PrecreateWeeks)
	if future == 0 {
		future = 2
	}
	week := EventWeekStart(now)
	if err := maintainEventWindow(ctx, db, week, week, true); err != nil {
		return fmt.Errorf("ensure current event partition: %w", err)
	}
	if err := maintainEventWindow(ctx, db, week.AddDate(0, 0, 7), week.AddDate(0, 0, 7*future), true); err != nil {
		slog.WarnContext(ctx, "precreate event partitions; will retry next run", "error", err)
		return nil
	}
	cutoff := EventCutoff(now, cfg.RetentionWeeks)
	if err := maintainEventWindow(ctx, db, time.Time{}, cutoff, false); err != nil {
		slog.WarnContext(ctx, "expire event partitions; will retry next run", "error", err)
	}
	return nil
}

// Create [first, last] or expire partitions ending on or before last. Each
// phase rechecks the catalog under its own transaction-scoped advisory lock.
func maintainEventWindow(ctx context.Context, db *gorm.DB, first, last time.Time, create bool) error {
	return db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SET LOCAL lock_timeout = '3s'").Error; err != nil {
			return err
		}
		if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtext('conversation_event_partitions'))").Error; err != nil {
			return err
		}
		if err := tx.Exec("SET LOCAL TIME ZONE 'UTC'").Error; err != nil {
			return err
		}
		if err := tx.Exec("SET LOCAL DateStyle TO 'ISO, YMD'").Error; err != nil {
			return err
		}
		var tables []struct {
			Name  string
			Bound string
		}
		if err := tx.Raw(`SELECT c.relname AS name, pg_get_expr(c.relpartbound,c.oid) AS bound
            FROM pg_inherits i JOIN pg_class c ON c.oid=i.inhrelid JOIN pg_class p ON p.oid=i.inhparent
            WHERE p.oid='conversation_events'::regclass AND p.relnamespace=c.relnamespace`).Scan(&tables).Error; err != nil {
			return err
		}
		present := make(map[string]bool)
		var expired []string
		for _, table := range tables {
			start, err := time.Parse(eventPartitionLayout, table.Name)
			if err != nil || start.Format(eventPartitionLayout) != table.Name || start.Weekday() != time.Monday {
				continue
			}
			end := start.AddDate(0, 0, 7)
			if create && (start.Before(first) || start.After(last)) || !create && end.After(last) {
				continue
			}
			if !strings.Contains(table.Bound, start.Format("2006-01-02 15:04:05+00")) || !strings.Contains(table.Bound, end.Format("2006-01-02 15:04:05+00")) {
				return fmt.Errorf("unexpected partition bounds: %s", table.Name)
			}
			present[table.Name] = true
			if !create {
				expired = append(expired, table.Name)
			}
		}
		for start := first; create && !start.After(last); start = start.AddDate(0, 0, 7) {
			name := start.Format(eventPartitionLayout)
			if present[name] {
				continue
			}
			ddl := fmt.Sprintf("CREATE TABLE %s PARTITION OF conversation_events FOR VALUES FROM ('%s') TO ('%s')", name, start.Format(time.RFC3339), start.AddDate(0, 0, 7).Format(time.RFC3339))
			if err := tx.Exec(ddl).Error; err != nil {
				return err
			}
		}
		for _, name := range expired {
			if err := tx.Exec("ALTER TABLE conversation_events DETACH PARTITION " + name).Error; err != nil {
				return err
			}
			if err := tx.Exec("DROP TABLE " + name).Error; err != nil {
				return err
			}
		}
		return nil
	})
}

func RunEventPartitionMaintenance(ctx context.Context, db *gorm.DB, cfg config.ConversationEventsConfig) {
	interval := time.Duration(cfg.MaintenanceIntervalHours) * time.Hour
	if interval <= 0 {
		interval = 24 * time.Hour
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			if err := MaintainEventPartitions(ctx, db, cfg, now); err != nil && ctx.Err() == nil {
				slog.Error("maintain conversation event partitions", "error", err)
			}
		}
	}
}
