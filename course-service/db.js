require("dotenv").config();
const Database = require("better-sqlite3");

const dbPath = process.env.DB_PATH || "./course.db";
const db = new Database(dbPath);

db.pragma("journal_mode = WAL");

db.exec(`
  CREATE TABLE IF NOT EXISTS courses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT,
    faculty TEXT,
    department TEXT,
    capacity INTEGER NOT NULL DEFAULT 0,
    enrolled_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  )
`);

const existingColumns = db.prepare("PRAGMA table_info(courses)").all().map((c) => c.name);
if (!existingColumns.includes("faculty")) {
  db.exec("ALTER TABLE courses ADD COLUMN faculty TEXT");
}
if (!existingColumns.includes("department")) {
  db.exec("ALTER TABLE courses ADD COLUMN department TEXT");
}
// year: 1-4 for mandatory courses grouped by class year; NULL for electives,
// which aren't tied to a fixed year since they can open in different terms.
if (!existingColumns.includes("year")) {
  db.exec("ALTER TABLE courses ADD COLUMN year INTEGER");
}
if (!existingColumns.includes("is_elective")) {
  db.exec("ALTER TABLE courses ADD COLUMN is_elective INTEGER NOT NULL DEFAULT 0");
}
if (!existingColumns.includes("code")) {
  db.exec("ALTER TABLE courses ADD COLUMN code TEXT");
}
// Prerequisite, referenced by course code (not id) so seed data can be
// authored declaratively without a two-pass insert to resolve ids first.
// NULL means the course has no prerequisite.
if (!existingColumns.includes("prerequisite_code")) {
  db.exec("ALTER TABLE courses ADD COLUMN prerequisite_code TEXT");
}
// Turkish course name (name only — descriptions stay English-only). NULL
// for rows created before this column existed; the frontend falls back to
// `name` in that case.
if (!existingColumns.includes("name_tr")) {
  db.exec("ALTER TABLE courses ADD COLUMN name_tr TEXT");
}

module.exports = db;
