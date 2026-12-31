package servicedelegation

import (
	"golang.org/x/time/rate"
	"os"
	"strconv"
	"time"
)

type rateEntry struct {
	limiter *rate.Limiter
	used    time.Time
}

func configuredRate(name string, fallback int) int {
	v, e := strconv.Atoi(os.Getenv(name))
	if e != nil || v < 1 || v > 100000 {
		return fallback
	}
	return v
}
func (g *ReplayGuard) allowEntry() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.entry == nil {
		n := configuredRate("MAGICCHAT_DELEGATION_ENTRY_RATE", 100)
		g.entry = rate.NewLimiter(rate.Limit(n), n*2)
	}
	return g.entry.Allow()
}
func (g *ReplayGuard) allowClient(instance string) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.clients == nil {
		g.clients = map[string]rateEntry{}
	}
	now := time.Now()
	for k, v := range g.clients {
		if now.Sub(v.used) > time.Minute {
			delete(g.clients, k)
		}
	}
	v, ok := g.clients[instance]
	if !ok {
		n := configuredRate("MAGICCHAT_DELEGATION_CLIENT_RATE", 10)
		v.limiter = rate.NewLimiter(rate.Limit(n), n*2)
	}
	v.used = now
	g.clients[instance] = v
	return v.limiter.Allow()
}

func (g *ReplayGuard) allowGrant(grant Grant, audience string) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.grants == nil {
		g.grants = map[string]rateEntry{}
	}
	now := time.Now()
	for k, v := range g.grants {
		if now.Sub(v.used) > time.Minute {
			delete(g.grants, k)
		}
	}
	key := grant.Instance + "\x00" + grant.GrantID + "\x00" + audience
	v, ok := g.grants[key]
	if !ok {
		if len(g.grants) >= 10000 {
			return false
		}
		n := configuredRate("MAGICCHAT_DELEGATION_GRANT_RATE", 5)
		v.limiter = rate.NewLimiter(rate.Limit(n), n*2)
	}
	v.used = now
	g.grants[key] = v
	return v.limiter.Allow()
}
