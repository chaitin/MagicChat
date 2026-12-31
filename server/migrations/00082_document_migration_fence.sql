-- +goose Up
CREATE TABLE document_migration_projects (
    project_id uuid PRIMARY KEY REFERENCES projects(id) ON DELETE RESTRICT,
    source_instance uuid NOT NULL,
    status text NOT NULL CHECK (status IN ('frozen', 'completed')),
    target_origin text NOT NULL DEFAULT '',
    publication_started boolean NOT NULL DEFAULT false,
    package_sha256 text NOT NULL DEFAULT '',
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- Enforce the fence at the storage boundary, including legacy clients, saves
-- and jobs which do not know about the migration command.
-- +goose StatementBegin
CREATE FUNCTION enforce_document_migration_fence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    before_row jsonb;
    after_row jsonb;
    candidates uuid[] := ARRAY[]::uuid[];
    pid uuid;
    did uuid;
    state text;
BEGIN
    -- Same lock as the migrator, shared for writers and exclusive for freeze.
    PERFORM pg_advisory_xact_lock_shared(85017326);
    IF TG_OP <> 'INSERT' THEN before_row := to_jsonb(OLD); END IF;
    IF TG_OP <> 'DELETE' THEN after_row := to_jsonb(NEW); END IF;
    IF TG_TABLE_NAME = 'projects' THEN
        candidates := ARRAY[coalesce((before_row->>'id')::uuid, (after_row->>'id')::uuid)];
    ELSIF TG_TABLE_NAME IN ('documents', 'project_groups') THEN
        candidates := ARRAY[(before_row->>'project_id')::uuid, (after_row->>'project_id')::uuid];
    ELSE
        FOREACH did IN ARRAY ARRAY[(before_row->>'document_id')::uuid, (after_row->>'document_id')::uuid] LOOP
            SELECT project_id INTO pid FROM documents WHERE id = did;
            candidates := array_append(candidates, pid);
        END LOOP;
    END IF;
    FOREACH pid IN ARRAY candidates LOOP
        IF pid IS NULL THEN CONTINUE; END IF;
        SELECT status INTO state FROM document_migration_projects WHERE project_id = pid;
        IF state IS NULL THEN CONTINUE; END IF;
        -- Project business metadata may evolve after cutover. Document source
        -- data, including remote bindings, remains permanently fenced.
        IF state = 'completed' AND TG_TABLE_NAME IN ('projects', 'project_groups') THEN
            IF TG_TABLE_NAME = 'projects' AND TG_OP = 'DELETE' THEN
                RAISE EXCEPTION 'migrated project source must be retained' USING ERRCODE = '55000';
            END IF;
            CONTINUE;
        END IF;
        RAISE EXCEPTION 'document migration source is % for project %', state, pid USING ERRCODE = '55000';
    END LOOP;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$;
-- +goose StatementEnd

-- +goose StatementBegin
DO $$
DECLARE resource text;
BEGIN
    FOREACH resource IN ARRAY ARRAY['projects','project_groups','documents','document_collab_states','document_office_contents','document_office_revisions','document_office_sessions','document_external_bindings'] LOOP
        EXECUTE format('CREATE TRIGGER document_migration_fence BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION enforce_document_migration_fence()', resource);
    END LOOP;
END;
$$;
-- +goose StatementEnd

-- +goose Down
-- Refuse to remove protection from sources which have already been cut over.
-- +goose StatementBegin
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM document_migration_projects) THEN
        RAISE EXCEPTION 'document migration fences must be resolved before rollback';
    END IF;
END $$;
-- +goose StatementEnd
-- +goose StatementBegin
DO $$
DECLARE resource text;
BEGIN
    FOREACH resource IN ARRAY ARRAY['projects','project_groups','documents','document_collab_states','document_office_contents','document_office_revisions','document_office_sessions','document_external_bindings'] LOOP
        EXECUTE format('DROP TRIGGER document_migration_fence ON %I', resource);
    END LOOP;
END;
$$;
-- +goose StatementEnd
DROP FUNCTION enforce_document_migration_fence();
DROP TABLE document_migration_projects;
