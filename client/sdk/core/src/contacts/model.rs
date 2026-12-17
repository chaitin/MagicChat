use super::*;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::fmt;

/// JSON 边界使用规范 UUID，常驻集合和成员名单只保留 16 字节。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(crate) struct Id([u8; 16]);
impl Id {
    pub fn parse(value: &str) -> Result<Self> {
        let invalid = || "invalid_id".to_owned();
        if value.len() != 36 {
            return Err(invalid());
        }
        let mut bytes = [0u8; 16];
        let mut raw = value.bytes();
        for (i, byte) in bytes.iter_mut().enumerate() {
            if matches!(i, 4 | 6 | 8 | 10) && raw.next() != Some(b'-') {
                return Err(invalid());
            }
            let mut hex = || {
                raw.next()
                    .and_then(|b| (b as char).to_digit(16))
                    .map(|n| n as u8)
                    .ok_or_else(invalid)
            };
            *byte = hex()? << 4 | hex()?;
        }
        Ok(Self(bytes))
    }
    pub fn read(v: &Value) -> Result<Self> {
        Self::parse(v.as_str().ok_or("invalid_id")?)
    }
    pub fn blob(self) -> Value {
        json!({"uuid":self})
    }
}
impl fmt::Display for Id {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let n = u128::from_be_bytes(self.0);
        write!(
            f,
            "{:08x}-{:04x}-{:04x}-{:04x}-{:012x}",
            n >> 96,
            (n >> 80) as u16,
            (n >> 64) as u16,
            (n >> 48) as u16,
            n & 0xffff_ffff_ffff
        )
    }
}
impl Serialize for Id {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.collect_str(self)
    }
}
impl<'de> Deserialize<'de> for Id {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        let s = String::deserialize(d)?;
        Self::parse(&s).map_err(serde::de::Error::custom)
    }
}

/// 与在线状态、目录关系及消息正文分开保存。名单只在完整群资料中存在。
#[derive(Deserialize, Serialize)]
pub(super) struct Profile {
    #[serde(default)]
    pub basic: bool,
    pub member_count: Option<usize>,
    // 仅基础卡片比完整群资料新时存在。绝不能拿卡片版本去确认旧名单。
    #[serde(skip)]
    pub members_version: Option<i64>,
    pub version: i64,
    #[serde(default)]
    pub name: Box<str>,
    pub avatar: Option<Box<str>>,
    pub nickname: Option<Box<str>>,
    pub email: Option<Box<str>>,
    pub phone: Option<Box<str>>,
    updated_at: Option<Box<str>>,
    pub description: Option<Box<str>>,
    pub creator_user_id: Option<Id>,
    pub visibility: Option<Box<str>>,
    announcement: Option<Box<str>>,
    posting_policy: Option<Box<str>>,
    #[serde(skip_serializing)]
    pub members: Option<Box<Roster>>,
}

#[derive(Deserialize, Serialize, Default)]
pub(super) struct Roster {
    user: Roles,
    app: Roles,
}
#[derive(Deserialize, Serialize, Default)]
struct Roles {
    owner: Vec<Id>,
    admin: Vec<Id>,
    member: Vec<Id>,
}
impl Roster {
    pub fn lists(&self) -> [(&'static str, &'static str, &[Id]); 6] {
        [
            ("user", "owner", &self.user.owner),
            ("user", "admin", &self.user.admin),
            ("user", "member", &self.user.member),
            ("app", "owner", &self.app.owner),
            ("app", "admin", &self.app.admin),
            ("app", "member", &self.app.member),
        ]
    }
    pub fn push(&mut self, ty: &str, role: &str, uid: Id) -> Result<()> {
        let roles = match ty {
            "user" => &mut self.user,
            "app" => &mut self.app,
            _ => return Err("bad_row".into()),
        };
        match role {
            "owner" => roles.owner.push(uid),
            "admin" => roles.admin.push(uid),
            "member" => roles.member.push(uid),
            _ => return Err("bad_row".into()),
        }
        Ok(())
    }
    pub fn user_count(&self) -> usize {
        self.user.owner.len() + self.user.admin.len() + self.user.member.len()
    }
}

impl Profile {
    pub fn restore(kind: &str, raw: &Value) -> Result<Self> {
        let mut profile = Self::parse(kind, raw)?;
        if let Some(v) = raw.get("members_version") {
            let version = seq(v)?;
            if profile.members.is_none() || version > profile.version {
                return Err("bad_row".into());
            }
            profile.members_version = Some(version);
        }
        Ok(profile)
    }
    pub fn preserve_details(&mut self, previous: &Self) {
        if self.basic && previous.members.is_some() {
            self.members_version = Some(previous.members_version.unwrap_or(previous.version));
            self.announcement = previous.announcement.clone();
            self.posting_policy = previous.posting_policy.clone();
        }
    }
    pub fn needs_details(&self) -> bool {
        self.basic || self.members_version.is_some_and(|n| n < self.version)
    }
    pub fn parse(kind: &str, raw: &Value) -> Result<Self> {
        let mut row = Self::deserialize(raw).map_err(|_| "bad_response")?;
        if row.basic && (kind != "groups" || row.members.is_some()) {
            return Err("bad_response".into());
        }
        if kind != "groups" {
            row.members = None;
        }
        if row.members.is_none() {
            row.announcement = None;
            row.posting_policy = None;
        }
        Ok(row)
    }
    // 仅关联用于识别实体的原始字段，不扩散邮箱、电话或群名单。
    pub fn linked(&self, (kind, id): (&str, Id)) -> Value {
        json!({"id":id,"type":kind.trim_end_matches('s'),"name":self.name,"nickname":self.nickname,"avatar":self.avatar})
    }
    pub fn matches(&self, keyword: &str) -> bool {
        [
            Some(self.name.as_ref()),
            self.nickname.as_deref(),
            self.email.as_deref(),
            self.phone.as_deref(),
            self.description.as_deref(),
        ]
        .into_iter()
        .flatten()
        .any(|s| s.to_lowercase().contains(keyword))
    }
    pub fn summary(&self, kind: &str, uid: Id) -> Value {
        let mut row = json!({"id":uid,"name":self.name});
        if let Some(v) = &self.avatar {
            row["avatar"] = json!(v);
        }
        if let Some(v) = &self.nickname {
            row["nickname"] = json!(v);
        }
        if kind == "apps" {
            row["creator_user_id"] = json!(self.creator_user_id);
            if let Some(v) = &self.description {
                row["description"] = json!(v);
            }
        }
        if let Some(count) = self
            .member_count
            .or_else(|| self.members.as_ref().map(|m| m.user_count()))
        {
            row["memberCount"] = json!(count);
        }
        row
    }
    fn base(&self, kind: &str, uid: Id) -> Value {
        let mut row = json!(self);
        row.as_object_mut().unwrap().retain(|_, v| !v.is_null());
        if !self.basic {
            row.as_object_mut().unwrap().remove("basic");
        }
        row["id"] = json!(uid);
        row["type"] = json!(kind.trim_end_matches('s'));
        if kind == "apps" {
            row["creator_user_id"] = json!(self.creator_user_id);
        }
        row
    }
    pub fn detail(&self, kind: &str, uid: Id, account: Id) -> Value {
        let mut row = self.base(kind, uid);
        if kind == "groups" {
            row["joined"] = json!(self.members.is_some());
        }
        if let Some(m) = &self.members {
            row["memberCount"] = json!(m.user_count());
            row["members"] = json!(m);
            if let Some((_, role, _)) = m
                .lists()
                .iter()
                .find(|(ty, _, ids)| *ty == "user" && ids.contains(&account))
            {
                row["myRole"] = json!(role);
            }
        }
        row
    }
    pub fn save(&self, kind: &str, uid: Id, now: i64, writes: &mut Vec<Value>) {
        use store::sql;
        let mut row = self.base(kind, uid);
        if matches!(kind, "groups" | "apps") {
            writes.push(cleanup::clear_marker(kind, uid));
        }
        if let Some(version) = self.members_version {
            // SQLite 已持有完整名单，此处只改基础行，不重写万人群成员。
            row.as_object_mut().unwrap().remove("basic");
            row["members_version"] = json!(version);
            row["members"] = json!(Roster::default());
        } else if kind == "groups" {
            writes.push(sql(
                "DELETE FROM group_members WHERE group_id=?",
                json!([uid.blob()]),
            ));
        }
        if let Some(m) = &self.members {
            // 空分组标记表示完整名单已入库，区别于未加入的公开群。每批只绑定一次群 ID 和角色。
            row["members"] = json!(Roster::default());
            for (ty, role, list) in m.lists() {
                for chunk in list.chunks(400) {
                    let mut args = vec![uid.blob(), json!(ty), json!(role)];
                    args.extend(chunk.iter().map(|id| id.blob()));
                    writes.push(sql(
                        &format!(
                            "INSERT INTO group_members SELECT ?,?,column1,? FROM (VALUES {})",
                            vec!["(?)"; chunk.len()].join(",")
                        ),
                        Value::Array(args),
                    ));
                }
            }
        }
        writes.push(sql(
            &format!("INSERT OR REPLACE INTO {kind} VALUES(?,?,?,?)"),
            json!([uid.blob(), self.version, row.to_string(), now]),
        ));
    }
}

#[derive(Serialize, Deserialize, PartialEq)]
pub(super) struct Presence {
    pub online: bool,
    pub last_online_at: Option<Box<str>>,
}

#[test]
fn id_roundtrip() {
    let s = "000000AB-0034-4567-ABCD-0123456789EF";
    let id = Id::parse(s).unwrap();
    assert_eq!(json!(id), s.to_lowercase());
    assert_eq!(serde_json::from_value::<Id>(json!(s)).unwrap(), id);
    assert!(Id::parse(&s.replace('-', "_")).is_err());
}
