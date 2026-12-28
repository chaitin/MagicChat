use super::*;

const DENIED: &str = "request_not_allowed";

// 路由按方法和完整分段匹配；不能用前缀放行未来新增的接口或绕过 IM 写入规则。
fn permitted(method: &str, path: &str) -> Result<()> {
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
        ("PUT", ["push", "grants"])
        | ("POST", ["push", "routes", "resolve"])
        | ("POST", ["me", "deactivation", "code"] | ["me", "deactivation"])
        | ("GET" | "PUT", ["push", "preferences"])
        | ("GET", ["push", "status"]) => Ok(()),
        ("POST", ["push", "grants", id, "revoke"])
        | ("POST", ["conversations", id, "reports"])
        | ("GET" | "PUT" | "DELETE", ["blocked-users", id])
            if valid(id) =>
        {
            Ok(())
        }
        _ => Err(DENIED.into()),
    }
}

impl Client {
    pub(crate) async fn business_request(&self, mut input: Value) -> Result {
        let fields = input.as_object().ok_or(DENIED)?;
        if fields
            .keys()
            .any(|key| !matches!(key.as_str(), "path" | "method" | "body"))
        {
            return Err(DENIED.into());
        }
        let method = input["method"].as_str().ok_or(DENIED)?.to_owned();
        let path = input["path"].as_str().ok_or(DENIED)?.to_owned();
        permitted(&method, &path)?;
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
