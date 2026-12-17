-- 无初始化记录与已成功取得空目录是两种不同状态。
CREATE TABLE directory_state (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1)
);
CREATE TABLE directory_entries (
    scope TEXT NOT NULL,
    id BLOB NOT NULL,
    PRIMARY KEY(scope,id)
) WITHOUT ROWID;
PRAGMA user_version=3;
