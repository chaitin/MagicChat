-- +goose Up
-- Internal service notifications may target the initiating user. Ordinary
-- direct-chat creation still rejects self targets at the application boundary.
ALTER TABLE direct_conversations DROP CONSTRAINT direct_conversations_user_order_check;
ALTER TABLE direct_conversations ADD CONSTRAINT direct_conversations_user_order_check CHECK (user_low_id <= user_high_id);
-- +goose Down
-- +goose StatementBegin
DO $$ BEGIN RAISE EXCEPTION 'notification self threads must be handled before rollback'; END $$;
-- +goose StatementEnd
