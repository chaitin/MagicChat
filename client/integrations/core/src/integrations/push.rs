use super::*;
fn opaque(value: &Value, key: &str) -> Result<String> {
    let value = text(value, key)?;
    if value.len() > 256
        || value
            .bytes()
            .any(|b| !b.is_ascii_alphanumeric() && !b"_-.:".contains(&b))
    {
        return Err("invalid_push_target".into());
    }
    Ok(value)
}
impl Client {
    pub(super) async fn integration_push(&self, op: &str, a: &Value) -> Result {
        match op {
            "integrations.push.register" => {
                let mut body = json!({"installation_id":opaque(a,"installationId")?,"grant_id":opaque(a,"grantId")?,"send_token":text(a,"sendToken")?,"expires_at":text(a,"expiresAt")?,"platform":text(a,"platform")?,"rtc_device_id":opaque(a,"ringDeviceId")?});
                if !matches!(body["platform"].as_str(), Some("ios" | "android")) {
                    return Err("invalid_platform".into());
                }
                match self
                    .integration_request("PUT", "/push/grants", body.clone(), false)
                    .await
                {
                    Err(code)
                        if code == "http:400:invalid_request" || code == "invalid_request" =>
                    {
                        body.as_object_mut().unwrap().remove("rtc_device_id");
                        self.integration_request("PUT", "/push/grants", body, false)
                            .await
                    }
                    result => result,
                }
            }
            "integrations.push.revoke" => {
                let installation = opaque(a, "installationId")?;
                self.integration_request(
                    "POST",
                    &format!("/push/grants/{installation}/revoke"),
                    json!({"grant_id":opaque(a,"grantId")?}),
                    false,
                )
                .await
            }
            "integrations.push.route" => {
                let token = text(a, "routeToken")?;
                if !(32..=4096).contains(&token.len()) || token.chars().any(char::is_control) {
                    return Err("invalid_route".into());
                }
                let value = self
                    .integration_request(
                        "POST",
                        "/push/routes/resolve",
                        json!({"route_token":token}),
                        false,
                    )
                    .await?;
                let conversation = text(&value, "conversation_id")?;
                if value["message_id"].as_str().is_none_or(str::is_empty)
                    && value["rtc_session_id"].as_str().is_none_or(str::is_empty)
                {
                    return Err("bad_response".into());
                }
                let mut result = json!({"conversationId":conversation,"messageId":value["message_id"].as_str().unwrap_or("")});
                if value["rtc_session_id"].is_string() {
                    result["rtcSessionId"] = value["rtc_session_id"].clone();
                    result["rtcInvitationId"] = value["rtc_invitation_id"].clone();
                }
                Ok(result)
            }
            _ => Err("unknown_command".into()),
        }
    }
}
