use super::*;

const DENIED: &str = "request_not_allowed";
const PAGE: &[&str] = &["limit", "cursor"];
const TASKS: &[&str] = &[
    "limit",
    "cursor",
    "keyword",
    "status",
    "priority",
    "assignee_user_id",
    "label",
    "start_date_from",
    "start_date_to",
    "due_date_from",
    "due_date_to",
];

// 路由按方法和完整分段匹配；不能用前缀放行未来新增的接口或绕过 IM 写入规则。
fn permitted(method: &str, path: &str) -> Result<&'static [&'static str]> {
    if path.len() > 256 {
        return Err(DENIED.into());
    }
    let parts = path
        .strip_prefix('/')
        .ok_or(DENIED)?
        .split('/')
        .collect::<Vec<_>>();
    let valid = |v: &str| uuid(v).is_ok();
    match (method, parts.as_slice()) {
        ("GET", ["projects"]) => Ok(PAGE),
        ("GET", ["v2", "sync", "groups", id, "projects"]) if valid(id) => Ok(&[]),
        ("GET", ["projects", p, "groups" | "members"]) if valid(p) => Ok(PAGE),
        ("GET", ["projects", p, "tasks"]) if valid(p) => Ok(TASKS),
        ("GET", ["projects", p, "tasks", t, "activities"]) if valid(p) && valid(t) => Ok(PAGE),
        ("POST", ["projects"])
        | ("PUT", ["push", "grants"])
        | ("POST", ["push", "routes", "resolve"])
        | ("POST", ["me", "deactivation", "code"] | ["me", "deactivation"])
        | ("GET" | "PUT", ["push", "preferences"])
        | ("GET", ["push", "status"]) => Ok(&[]),
        ("POST", ["push", "grants", id, "revoke"])
        | ("POST", ["conversations", id, "reports"])
        | ("GET" | "PUT" | "DELETE", ["blocked-users", id])
            if valid(id) =>
        {
            Ok(&[])
        }
        ("GET" | "PATCH" | "DELETE", ["projects" | "documents", id])
        | ("POST", ["documents", id, "move"])
        | ("GET" | "POST", ["projects", id, "documents"])
        | ("POST", ["projects", id, "tasks"])
            if valid(id) =>
        {
            Ok(&[])
        }
        ("GET" | "PATCH" | "DELETE", ["projects", a, "tasks", b])
        | ("POST", ["projects", a, "tasks", b, "comments"])
        | ("PUT" | "DELETE", ["projects", a, "groups", b])
        | ("PUT" | "DELETE", ["conversations", a, "projects", b])
            if valid(a) && valid(b) =>
        {
            Ok(&[])
        }
        _ => Err(DENIED.into()),
    }
}

fn url(method: &str, input: &Value) -> Result<String> {
    let mut path = input["path"].as_str().ok_or(DENIED)?.to_owned();
    let allowed = permitted(method, &path)?;
    let Some(query) = input.get("query") else {
        return Ok(path);
    };
    let mut separator = '?';
    for (key, value) in query.as_object().ok_or(DENIED)? {
        if !allowed.contains(&key.as_str()) {
            return Err(DENIED.into());
        }
        let values = match value {
            Value::Array(items) if key == "label" && items.len() <= 100 => items.as_slice(),
            _ => std::slice::from_ref(value),
        };
        for item in values {
            path.push(separator);
            separator = '&';
            path.push_str(key);
            path.push('=');
            if key == "limit" && item.is_u64() {
                path.push_str(&item.to_string());
            } else {
                let raw = item.as_str().ok_or(DENIED)?;
                if raw.len() > 4096 {
                    return Err(DENIED.into());
                }
                runtime::push_encoded(&mut path, raw);
            }
            if path.len() > 16384 {
                return Err(DENIED.into());
            }
        }
    }
    Ok(path)
}

impl Client {
    pub(crate) async fn business_request(&self, mut input: Value) -> Result {
        let fields = input.as_object().ok_or(DENIED)?;
        if fields
            .keys()
            .any(|key| !matches!(key.as_str(), "path" | "method" | "query" | "body"))
        {
            return Err(DENIED.into());
        }
        let method = input["method"].as_str().ok_or(DENIED)?.to_owned();
        let path = url(&method, &input)?;
        // 验证码发送要求零字节请求；确认注销只允许一次提交八位数字。
        if path == "/me/deactivation/code" && input.get("body").is_some() {
            return Err(DENIED.into());
        }
        if path == "/me/deactivation" {
            let body = input["body"].as_object().ok_or(DENIED)?;
            let code = input["body"]["code"].as_str().ok_or(DENIED)?;
            if body.len() != 1 || code.len() != 8 || !code.bytes().all(|b| b.is_ascii_digit()) {
                return Err(DENIED.into());
            }
        }
        if let Some(body) = input.get("body") {
            if matches!(method.as_str(), "GET" | "DELETE") || !body.is_object() {
                return Err(DENIED.into());
            }
        }
        // 只重建已经核准的请求，不能从外部传入 headers、upload、凭据或完整 URL。
        let result = self
            .http(&method, &path, input["body"].take(), self.priority)
            .await;
        // 仅这个端点会把明确的验证码拒绝从 401 信封转换成传输错误。
        if path == "/me/deactivation"
            && self.execution.get() == runtime::Execution::SingleHttp
            && result.as_ref().err().is_some_and(|e| e == "invalid_code")
        {
            self.execution.set(runtime::Execution::Rejected);
        }
        result
    }
}
