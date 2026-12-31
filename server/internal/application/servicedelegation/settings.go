package servicedelegation

import (
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
	"time"

	"app/internal/config"
	"app/internal/store"
	"github.com/go-jose/go-jose/v3"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func ReadSettings(db *gorm.DB, strength string) (store.ServiceDelegationSettings, Settings, error) {
	var row store.ServiceDelegationSettings
	q := db
	if strength != "" {
		q = q.Clauses(clause.Locking{Strength: strength})
	}
	err := q.First(&row, "id = ?", 1).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		row = store.ServiceDelegationSettings{ID: 1, Version: 1, Payload: "{}", UpdatedAt: time.Now().UTC()}
		if err = db.Clauses(clause.OnConflict{DoNothing: true}).Create(&row).Error; err != nil {
			return row, Settings{}, err
		}
		q = db
		if strength != "" {
			q = q.Clauses(clause.Locking{Strength: strength})
		}
		err = q.First(&row, "id = ?", 1).Error
	}
	var cfg Settings
	if err == nil {
		err = json.Unmarshal([]byte(row.Payload), &cfg)
		// A fresh user grant is not administrator consent to widen a legacy
		// directional/allowlist policy into the registered-clients model.
		if cfg.AccessModel != RegisteredClientsAccessModel {
			cfg.Config.Enabled = false
		}
		for i := range cfg.Config.Resources {
			cfg.Config.Resources[i].Audience = AudienceForClient(cfg.Config.Resources[i].ClientID)
		}
	}
	return row, cfg, err
}

// Maintenance writes patch only their owned fields in the stored payload.
// ReadSettings projects legacy configuration for current readers; serializing
// that projection would discard unconfirmed policies, keys and audiences.
// SaveSettings replaces the payload only after access-model confirmation.
func writeSettingsFields(db *gorm.DB, row store.ServiceDelegationSettings, fields map[string]any) error {
	var payload map[string]json.RawMessage
	if err := json.Unmarshal([]byte(row.Payload), &payload); err != nil {
		return err
	}
	if payload == nil {
		payload = map[string]json.RawMessage{}
	}
	for name, value := range fields {
		data, err := json.Marshal(value)
		if err != nil {
			return err
		}
		payload[name] = data
	}
	data, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	return db.Model(&row).Updates(map[string]any{"payload": string(data), "version": row.Version + 1, "updated_at": time.Now().UTC()}).Error
}

func View(db *gorm.DB, clients []config.OIDCClient) (State, int64, error) {
	row, cfg, err := ReadSettings(db, "")
	if err != nil {
		return State{}, 0, err
	}
	view := State{Config: cfg.Config, ActivationGeneration: cfg.Activation, Bindings: []Binding{}, ScopeCatalog: ScopeCatalog(), ApprovalRequired: cfg.RequiresApproval()}
	if view.Senders == nil {
		view.Senders = []Sender{}
	}
	if view.Resources == nil {
		view.Resources = []Resource{}
	}
	ids := make([]string, 0, len(cfg.Instances))
	for id := range cfg.Instances {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	for _, id := range ids {
		var instance string
		for _, c := range clients {
			if c.ID == id {
				instance = c.InstanceID
				break
			}
		}
		view.Bindings = append(view.Bindings, Binding{id, cfg.Instances[id], instance == "" || instance != cfg.Instances[id]})
	}
	view.JWKSStatus = map[string]JWKSStatus{}
	for _, sender := range view.Senders {
		c, ok := clientByID(clients, sender.ClientID)
		status := JWKSStatus{}
		if ok {
			status.URL, _ = SenderJWKSURL(c)
			snapshot := cfg.JWKSSnapshots[c.ID]
			if snapshot.matches(c) && cfg.Instances[c.ID] == c.InstanceID {
				status.SyncedAt, status.ValidUntil = &snapshot.SyncedAt, &snapshot.ValidUntil
				if _, valid := cfg.senderKeyDeadline(c, time.Now().UTC()); valid {
					if err := db.Model(&store.ServiceDelegationSenderKey{}).Where("owner_instance = ? AND credential_generation = ? AND active = ?", c.InstanceID, c.CredentialGeneration, true).Count(&status.ActiveKeys).Error; err != nil {
						return State{}, 0, err
					}
				}
			}
		}
		view.JWKSStatus[sender.ClientID] = status
	}

	return view, row.Version, nil
}

var scopeName = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_-]*\.[A-Za-z0-9_.:-]+$`)

func set(values []string, validate func(string) bool) bool {
	seen := map[string]bool{}
	for _, v := range values {
		if seen[v] || !validate(v) {
			return false
		}
		seen[v] = true
	}
	return true
}
func subset(a, b []string) bool {
	for _, v := range a {
		if !slices.Contains(b, v) {
			return false
		}
	}
	return true
}
func validUUID(v string) bool { u, e := uuid.Parse(v); return e == nil && u.String() == v }
func jktValid(v string) bool {
	b, e := base64.RawURLEncoding.DecodeString(v)
	return e == nil && len(b) == 32 && base64.RawURLEncoding.EncodeToString(b) == v
}
func validScopes(v []string) bool {
	return len(v) > 0 && len(v) <= 100 && set(v, func(s string) bool { return len(s) <= 120 && scopeName.MatchString(s) && !strings.Contains(s, "*") })
}

// Retaining an inactive source must not prevent administrators from narrowing
// existing access. New bindings and broader access still require valid sources.
func accessDoesNotExpand(old, next Config) bool {
	if next.Enabled && !old.Enabled {
		return false
	}
	for _, sender := range next.Senders {
		if !slices.ContainsFunc(old.Senders, func(s Sender) bool { return s.ClientID == sender.ClientID }) {
			return false
		}
	}
	for _, resource := range next.Resources {
		if !slices.ContainsFunc(old.Resources, func(r Resource) bool {
			return r.ClientID == resource.ClientID && (!resource.Enabled || r.Enabled) && subset(resource.Scopes, r.Scopes)
		}) {
			return false
		}
	}
	return true
}

func SaveSettings(db *gorm.DB, clients []config.OIDCClient, expected int64, input Config, reapprove []string, confirmAccessModel ...bool) error {
	row, old, err := ReadSettings(db, "UPDATE")
	if err != nil {
		return err
	}
	if row.Version != expected {
		return ErrConflict
	}
	if old.RequiresApproval() && (len(confirmAccessModel) == 0 || !confirmAccessModel[0]) {
		return invalid("升级后的委托访问范围需要管理员明确确认")
	}
	if len(input.Senders) > 100 || len(input.Resources) > 100 {
		return invalid("委托配置过大")
	}
	// Keep caller-owned slices intact. Existing custom audience values are
	// replaced by the deterministic mapping on reads and management saves.
	input.Resources = slices.Clone(input.Resources)
	for i := range input.Resources {
		input.Resources[i].Audience = AudienceForClient(input.Resources[i].ClientID)
	}
	next := old
	next.Config = input
	next.AccessModel = RegisteredClientsAccessModel
	if next.Instances == nil {
		next.Instances = map[string]string{}
	}
	if next.ResourceGenerations == nil {
		next.ResourceGenerations = map[string]string{}
	}
	if next.SenderGenerations == nil {
		next.SenderGenerations = map[string]string{}
	}
	if next.Activation == "" || old.AccessModel != RegisteredClientsAccessModel || old.Config.Enabled != input.Enabled {
		next.Activation = uuid.NewString()
	}
	rebinding := map[string]bool{}
	if !set(reapprove, func(id string) bool {
		c, ok := clientByID(clients, id)
		bound := old.Instances[id]
		return ok && bound != "" && bound != c.InstanceID
	}) {
		return invalid("重新批准名单必须是当前实例失配的客户端")
	}
	for _, id := range reapprove {
		rebinding[id] = true
	}
	referenced := map[string]bool{}
	bind := func(id string) error {
		c, ok := clientByID(clients, id)
		bound := old.Instances[id]
		if !ok && bound == "" {
			return invalid("来源和目标必须已登记且启用")
		}
		if bound == "" || rebinding[id] {
			next.Instances[id] = c.InstanceID
		}
		referenced[id] = true
		return nil
	}
	senders := map[string]Sender{}
	resources := map[string]Resource{}
	retainingAccess := len(reapprove) == 0 && accessDoesNotExpand(old.Config, input)
	for _, sender := range input.Senders {
		if _, exists := senders[sender.ClientID]; exists {
			return invalid("来源客户端重复")
		}
		if err = bind(sender.ClientID); err != nil {
			return err
		}
		if input.Enabled {
			c, ok := clientByID(clients, sender.ClientID)
			if !ok || next.Instances[sender.ClientID] != c.InstanceID {
				if !retainingAccess || old.Instances[sender.ClientID] == "" {
					return invalid("启用委托前必须登记并启用来源客户端")
				}
			} else if _, err := SenderJWKSURL(c); err != nil {
				return invalid(err.Error())
			}
		}
		if next.SenderGenerations[sender.ClientID] == "" || rebinding[sender.ClientID] {
			next.SenderGenerations[sender.ClientID] = uuid.NewString()
		}
		senders[sender.ClientID] = sender
	}
	if err := ValidateSenderJWKSURLs(clients, input.Senders, next.Instances); err != nil {
		return err
	}
	// An in-flight refresh from a prior configuration must not restore trust.
	for id, snapshot := range next.JWKSSnapshots {
		c, ok := clientByID(clients, id)
		if !ok || next.Instances[id] != c.InstanceID || !snapshot.matches(c) || senders[id].ClientID == "" {
			delete(next.JWKSSnapshots, id)
		}
	}
	audiences := map[string]bool{"magicchat-integrations": true}
	for _, c := range clients {
		audiences[c.ID] = true
	}
	for i, r := range input.Resources {
		var serviceType string
		for _, client := range clients {
			if client.ID == r.ClientID {
				serviceType = client.EffectiveServiceType()
				break
			}
		}
		if _, exists := resources[r.ClientID]; exists || !validResourceScopes(serviceType, r.Scopes) {
			return invalid("目标客户端或业务权限无效或重复")
		}
		if audiences[r.Audience] {
			return invalid("目标 API 标识与现有客户端冲突，请调整客户端 ID")
		}
		if err = bind(r.ClientID); err != nil {
			return err
		}
		audiences[r.Audience] = true
		if rebinding[r.ClientID] {
			r.Enabled = false
			next.Config.Resources[i] = r
		}
		var prior *Resource
		for _, o := range old.Config.Resources {
			if o.ClientID == r.ClientID {
				copy := o
				prior = &copy
			}
		}
		if prior == nil || rebinding[r.ClientID] || prior.Audience != r.Audience || prior.Enabled && !r.Enabled || !subset(prior.Scopes, r.Scopes) {
			next.ResourceGenerations[r.ClientID] = uuid.NewString()
		}
		resources[r.ClientID] = r
	}
	// A source removed and readded must establish new user grants.
	for _, sender := range old.Config.Senders {
		if _, present := senders[sender.ClientID]; !present {
			next.SenderGenerations[sender.ClientID] = uuid.NewString()
		}
	}
	// Preserve binding history so a recreated client never inherits old approval.
	for _, id := range reapprove {
		if !referenced[id] {
			return invalid("重新批准必须完整提交关联配置")
		}
	}
	// Only removal retires a configured source here. Keys are otherwise
	// maintained exclusively by authenticated JWKS synchronization.
	var active []store.ServiceDelegationSenderKey
	if err = db.Where("active = ?", true).Find(&active).Error; err != nil {
		return err
	}
	now := time.Now().UTC()
	for _, k := range active {
		keep := false
		for id := range senders {
			c, ok := clientByID(clients, id)
			if ok && next.Instances[id] == c.InstanceID && k.OwnerInstance == c.InstanceID && k.CredentialGeneration == c.CredentialGeneration {
				keep = true
				break
			}
		}
		if !keep {
			if err = db.Model(&k).Updates(map[string]any{"active": false, "retired_at": now}).Error; err != nil {
				return err
			}
		}
	}

	if input.Enabled && len(next.SigningKeys) == 0 {
		key, e := rsa.GenerateKey(rand.Reader, 3072)
		if e != nil {
			return e
		}
		next.SigningKeys = []jose.JSONWebKey{{Key: key, KeyID: uuid.NewString(), Algorithm: "RS256", Use: "sig"}}
		b := make([]byte, 32)
		if _, e = rand.Read(b); e != nil {
			return e
		}
		next.NonceKey = base64.RawURLEncoding.EncodeToString(b)
	}
	data, err := json.Marshal(next)
	if err != nil {
		return err
	}
	return db.Model(&row).Updates(map[string]any{"version": row.Version + 1, "payload": string(data), "updated_at": now}).Error
}
func RetireClientKeys(db *gorm.DB, instance string) error {
	return db.Model(&store.ServiceDelegationSenderKey{}).Where("owner_instance = ? AND active = ?", instance, true).Updates(map[string]any{"active": false, "retired_at": time.Now().UTC()}).Error
}

// Changing a client's service type requires a fresh target configuration and
// generation, so switching back cannot reactivate historical target grants.
func RemoveClientResource(db *gorm.DB, id string) error {
	row, cfg, err := ReadSettings(db, "UPDATE")
	if err != nil {
		return err
	}
	if !slices.ContainsFunc(cfg.Config.Resources, func(r Resource) bool { return r.ClientID == id }) {
		return nil
	}
	var payload struct {
		Config map[string]json.RawMessage `json:"config"`
	}
	if err := json.Unmarshal([]byte(row.Payload), &payload); err != nil {
		return err
	}
	var resources []json.RawMessage
	if err := json.Unmarshal(payload.Config["resources"], &resources); err != nil {
		return err
	}
	retained := make([]json.RawMessage, 0, len(resources)-1)
	for i, resource := range cfg.Config.Resources {
		if resource.ClientID != id {
			retained = append(retained, resources[i])
		}
	}
	payload.Config["resources"], err = json.Marshal(retained)
	if err != nil {
		return err
	}
	if cfg.ResourceGenerations == nil {
		cfg.ResourceGenerations = map[string]string{}
	}
	cfg.ResourceGenerations[id] = uuid.NewString()
	return writeSettingsFields(db, row, map[string]any{"config": payload.Config, "resource_generations": cfg.ResourceGenerations})
}
func ActiveKey(db *gorm.DB, c config.OIDCClient, jkt string) (bool, error) {
	_, cfg, err := ReadSettings(db, "")
	if err != nil {
		return false, err
	}
	if _, valid := cfg.senderKeyDeadline(c, time.Now().UTC()); !valid {
		return false, nil
	}
	var n int64
	err = db.Model(&store.ServiceDelegationSenderKey{}).Where("jkt = ? AND owner_instance = ? AND credential_generation = ? AND active = ?", jkt, c.InstanceID, c.CredentialGeneration, true).Count(&n).Error
	return n == 1, err
}
