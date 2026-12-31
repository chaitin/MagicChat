import Foundation
import SQLite3

func execute(_ db: OpaquePointer?, _ sql: String) throws {
    var error: UnsafeMutablePointer<CChar>?
    guard sqlite3_exec(db, sql, nil, nil, &error) == SQLITE_OK else {
        defer { sqlite3_free(error) }
        throw NSError(domain: "SQLiteMigration", code: 1,
                      userInfo: [NSLocalizedDescriptionKey: error.map { String(cString: $0) } ?? "SQLite error"])
    }
}

func text(_ db: OpaquePointer?, _ sql: String) -> String? {
    var statement: OpaquePointer?
    precondition(sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK)
    defer { sqlite3_finalize(statement) }
    precondition(sqlite3_step(statement) == SQLITE_ROW)
    return sqlite3_column_text(statement, 0).map { String(cString: $0) }
}

let directory = CommandLine.arguments[1]
let migrations = try FileManager.default.contentsOfDirectory(atPath: directory)
    .filter { $0.hasSuffix(".sql") }.sorted()
var db: OpaquePointer?
precondition(sqlite3_open(":memory:", &db) == SQLITE_OK)
defer { sqlite3_close(db) }
print("System SQLite \(String(cString: sqlite3_libversion()))")
for file in migrations {
    try execute(db, String(contentsOfFile: directory + "/" + file, encoding: .utf8))
    print("PASS \(file)")
}
precondition(text(db, "PRAGMA user_version") == "9")

let body = #"{"body":{"type":"forward_bundle","items":[{"body":{"type":"ui","version":1,"blocks":[{"type":"row","items":[{"type":"text","text":"Visible title"},{"type":"choice","title":"Pick one","options":[{"id":"private-option-key","label":"Public label"}],"answer":{"value":"hidden secret"}}]}]}},{"body":{"type":"text","content":"Forward text"}}]}}"#
var insertion: OpaquePointer?
precondition(sqlite3_prepare_v2(db, "INSERT INTO messages(conversation_id,sender_type,data,created) VALUES(zeroblob(16),'user',?,42)", -1, &insertion, nil) == SQLITE_OK)
body.withCString {
    precondition(sqlite3_bind_text(insertion, 1, $0, -1, nil) == SQLITE_OK)
    precondition(sqlite3_step(insertion) == SQLITE_DONE)
}
sqlite3_finalize(insertion)
let searchable = text(db, "SELECT search_text FROM messages")!
for value in ["visible title", "pick one", "public label", "forward text"] {
    precondition(searchable.contains(value), "missing public search text")
}
for value in ["private-option-key", "hidden secret"] {
    precondition(!searchable.contains(value), "private choice data entered search")
}
try execute(db, "UPDATE messages SET revoked=1")
precondition(text(db, "SELECT search_text FROM messages") == nil)
print("PASS forwarded UI search, public choice labels and revocation")
