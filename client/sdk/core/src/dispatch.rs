//! 保持既有桥接命令名，入口只路由，不直接读写数据库。
use super::*;

impl Client {
    pub(crate) async fn call(&self, op: &str, a: Value, p: usize, request: u64) -> Result {
        if matches!(op, "start" | "migration.start") {
            return self.start(&a, op == "migration.start").await;
        }
        if !self.ready.get() {
            return Err("not_started".into());
        }
        if self.migration.get() && !migration::command(op) {
            return Err("migration_restricted".into());
        }
        match op {
            "migration.cache" if self.migration.get() => self.cache_for_migration(&a).await,
            "reconnect" => self.reconnect(),
            "online" => {
                self.set_online(a["online"] == true);
                Ok(Value::Null)
            }
            "account.me" | "account.verify" | "account.update" | "account.avatar" => {
                self.account_profile(op, &a, p).await
            }
            "logout" => self.logout().await,
            "sync" => {
                let ids = array(&a["ids"])?
                    .iter()
                    .map(|v| uuid(v.as_str().unwrap_or("")))
                    .collect::<Result<Vec<_>>>()?;
                if ids.is_empty() && a["targeted"] == true {
                    return Ok(json!({"failed":[]}));
                }
                self.synchronize(ids, p).await
            }
            "business.request" => self.business_request(a).await,

            _ if op.starts_with("typing.") => self.typing(op, &a).await,
            "notifications.enabled" => self.set_notifications_enabled(&a),
            "device.foreground" | "device.lifecycle" => {
                let active = a["foreground"].as_bool().ok_or("invalid_foreground")?;
                if op == "device.lifecycle" {
                    self.native_lifecycle(active).await
                } else {
                    self.set_foreground(active)
                }
                Ok(Value::Null)
            }
            "device.release" => {
                self.release_presence().await;
                Ok(Value::Null)
            }

            "contacts.summary" => self.directory_summary(),
            "contacts.refresh" => self.refresh_directory().await,
            "contacts.list" => self.list_contacts(&a).await,
            _ if op.starts_with("avatars.") => self.avatars(op, &a, request).await,
            _ if op.starts_with("stickers.") => self.stickers(op, &a).await,
            _ if op.starts_with("apps.") => self.manage_app(op, &a).await,
            _ if op.starts_with("groups.") => self.group_command(op, &a, p).await,
            _ if op.starts_with("attachments.") => self.attachments(op, &a).await,
            "storage.usage" => self.storage_usage(request).await,
            "storage.clear" => self.clear_cache().await,
            "storage.clearAttachments" => self.clear_attachment_kind(&a).await,
            "users" | "groups" | "apps" | "presence.get" => {
                self.profiles_query(op, &a, p, request).await
            }
            "drafts.list" | "drafts.get" | "drafts.save" | "drafts.saveVersion"
            | "drafts.snapshot" | "drafts.clear" => self.draft(op, &a).await,

            "conversations.get" | "conversations.list" => self.query_conversations(op, &a, p).await,
            "conversations.unread" => self.unread_summary(),
            "conversations.create" => self.create_conversation(&a, p).await,
            "read" => self.mark_read(&a).await,
            "topic.get" => self.topic_detail(&a).await,
            "topic.list" => self.topic_list(&a).await,
            "messages.searchCloud" => self.cloud_search(&a).await,
            "messages.cloudAttachments" => self.cloud_attachments(&a).await,
            "messages.uiWindow.open" | "messages.uiWindow.close" => {
                self.ui_window(&a, op.ends_with("open"))
            }
            "messages.list" => {
                let cid = id(&a, "conversationId")?;
                let epoch = self.ui_window_epoch(&cid);
                let mut page = self.list_messages(&a, p).await?;
                page["windowId"] = a["windowId"].clone();
                let cid = id(&a, "conversationId")?;
                if epoch == self.ui_window_epoch(&cid) {
                    self.verify_ui_window(&cid, &mut page, a["localOnly"] == true)
                        .await?;
                }
                page.as_object_mut().unwrap().remove("windowId");
                Ok(page)
            }
            "messages.get" => self.message_by_id(&a).await,
            "messages.forward" => self.forward(&a, p).await,
            "messages.reactionUsers" => self.reaction_users(&a, p).await,
            "messages.search" | "messages.attachments" => {
                self.search_messages(&a, op == "messages.attachments", request)
                    .await
            }
            "messages.locate" => {
                let cid = id(&a, "conversationId")?;
                let epoch = self.ui_window_epoch(&cid);
                let mut page = self.locate(&a, p).await?;
                page["windowId"] = a["windowId"].clone();
                let cid = id(&a, "conversationId")?;
                if epoch == self.ui_window_epoch(&cid) {
                    self.verify_ui_window(&cid, &mut page, false).await?;
                }
                page.as_object_mut().unwrap().remove("windowId");
                Ok(page)
            }
            "messages.pending" => self.pending_messages().await,
            "messages.send" | "messages.sendAttachment" => self.send(&a, p).await,
            "messages.sendWithDraft" if a["consumeDraft"].is_object() => self.send(&a, p).await,
            "messages.retry" => self.retry(seq(&a["localId"])?).await,
            "messages.retryImage" => self.retry_image(&a).await,
            "messages.deleteFailed" => self.delete_failed(&a).await,
            "messages.revoke" | "react" | "vote" => self.message_action(op, &a, p).await,
            _ => self.conversation_command(op, &a, p).await,
        }
    }
}
