package servicedelegation

import "slices"

// MagicDoc's v1 scope draft, ec00491f92ba770f9a2552ec52d27b7660aef021.
// These business permissions are isolated from ordinary OIDC login/machine scopes.
var magicDocScopeCatalog = []ScopeDefinition{
	{"magicdoc.documents.read", "读取文档元数据（不含正文）"},
	{"magicdoc.documents.create", "创建空白文档（使用默认权限）"},
	{"magicdoc.documents.write", "修改文档属性或移动文档"},
	{"magicdoc.documents.delete", "回收或恢复文档（不含永久删除）"},
	{"magicdoc.content.read", "读取正文或表格数据"},
	{"magicdoc.content.write", "写入初始正文或更新正文"},
	{"magicdoc.documents.export", "导出文档或下载原件"},
	{"magicdoc.spaces.read", "读取可见空间"},
	{"magicdoc.spaces.create", "创建空间"},
	{"magicdoc.spaces.manage", "管理空间属性或归档"},
	{"magicdoc.folders.read", "读取目录结构"},
	{"magicdoc.folders.create", "创建目录"},
	{"magicdoc.folders.write", "重命名或移动目录"},
	{"magicdoc.folders.delete", "回收或恢复目录（不含永久删除）"},
	{"magicdoc.permissions.read", "读取直接或继承授权"},
	{"magicdoc.permissions.write", "管理成员授权及继承（不含转移所有权）"},
	{"magicdoc.permissions.check", "检查当前用户可执行的操作"},
	{"magicdoc.links.read", "读取分享链接配置（不含密码明文）"},
	{"magicdoc.links.write", "管理分享链接（不含成员授权）"},
}

func MagicDocScopeCatalog() []ScopeDefinition { return slices.Clone(magicDocScopeCatalog) }

func knownMagicDocScope(scope string) bool {
	for _, definition := range magicDocScopeCatalog {
		if definition.Scope == scope {
			return true
		}
	}
	return false
}
