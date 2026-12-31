package servicedelegation

import (
	"context"
	"time"

	"app/internal/store"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Cleanup retains the origin, revocation rows and historical token facts until
// the absolute grant deadline, with ten minutes of operational margin. Key
// ownership and generation history are never collected.
func Cleanup(ctx context.Context, db *gorm.DB) error {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	return db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if tx.Dialector.Name() == "postgres" {
			if e := tx.Exec("SET LOCAL lock_timeout = '500ms'").Error; e != nil {
				return e
			}
			if e := tx.Exec("SET LOCAL statement_timeout = '1500ms'").Error; e != nil {
				return e
			}
		}
		var origins []store.ServiceDelegationOrigin
		q := tx.Where("expires_at < ?", time.Now().UTC().Add(-10*time.Minute)).Order("expires_at").Limit(200)
		if tx.Dialector.Name() == "postgres" {
			q = q.Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"})
		}
		if e := q.Find(&origins).Error; e != nil {
			return e
		}
		for _, o := range origins {
			var targets []store.ServiceDelegationTarget
			if e := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("origin_id = ?", o.ID).Order("id").Find(&targets).Error; e != nil {
				return e
			}
			ids := []string{}
			for _, t := range targets {
				ids = append(ids, t.ID)
			}
			if len(ids) > 0 {
				var active int64
				if e := tx.Model(&store.ServiceDelegationToken{}).Where("target_id IN ? AND expires_at > ?", ids, time.Now().UTC()).Count(&active).Error; e != nil {
					return e
				}
				if active > 0 {
					continue
				}
				if e := tx.Where("target_id IN ?", ids).Delete(&store.ServiceDelegationToken{}).Error; e != nil {
					return e
				}
				if e := tx.Where("id IN ?", ids).Delete(&store.ServiceDelegationTarget{}).Error; e != nil {
					return e
				}
			}
			if e := tx.Delete(&o).Error; e != nil {
				return e
			}
		}
		if tx.Dialector.Name() == "postgres" {
			return tx.Exec(`DELETE FROM service_delegation_proof_replays WHERE (purpose,jkt,jti) IN (SELECT purpose,jkt,jti FROM service_delegation_proof_replays WHERE expires_at < ? ORDER BY expires_at LIMIT 1000 FOR UPDATE SKIP LOCKED)`, time.Now().UTC()).Error
		}
		return nil
	})
}
