require("dotenv").config();
const express = require("express");
const cors = require("cors");
const db = require("./db");
require("./seed");
const { logger } = require("./logger");

const app = express();
const PORT = process.env.PORT || 8002;
const INTERNAL_SECRET = process.env.COURSE_SERVICE_INTERNAL_SECRET || "change-me-internal-secret";
const ADMIN_SECRET = process.env.COURSE_SERVICE_ADMIN_SECRET || "change-me-admin-secret";

// Only Registration Service should be able to mutate enrollment counts directly.
function requireInternalSecret(req, res, next) {
  if (req.get("X-Internal-Secret") !== INTERNAL_SECRET) {
    return res.status(403).json({ detail: "Forbidden" });
  }
  next();
}

// There's no admin role/UI in this system yet — course catalog management is a
// one-off seeding/curriculum-update task, not a student- or advisor-facing
// feature, so a shared secret (mirroring the internal-secret pattern above) is
// enough to keep the write endpoints from being wide open to anyone who finds
// the URL, without building out a whole admin auth flow for it.
function requireAdminSecret(req, res, next) {
  if (req.get("X-Admin-Secret") !== ADMIN_SECRET) {
    return res.status(403).json({ detail: "Forbidden" });
  }
  next();
}

app.use(cors());
app.use(express.json());

// Request-level timing: logged as structured "METHOD path -> status Nms" so it
// can be grepped/aggregated for latency measurement (see docs/measurements.md).
app.use((req, res, next) => {
  const start = process.hrtime.bigint();
  res.on("finish", () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    logger.info(`${req.method} ${req.path} -> ${res.statusCode} ${ms.toFixed(1)}ms`);
  });
  next();
});

app.get("/health", (req, res) => {
  res.json({ status: "ok", service: "course-service" });
});

// List courses, optionally filtered. `department` is stored as a joined
// string (e.g. "Software Engineering / Computer Engineering") for courses
// shared across departments, so it matches on substring rather than exact
// equality. `code` is an exact match (used internally by Registration
// Service to resolve a prerequisite code to a course row). `search` matches
// a free-text term against code, name, and description. `year` and
// `is_elective` are exact matches for narrowing the catalog view.
app.get("/courses", (req, res) => {
  const { department, code, search, year, is_elective } = req.query;

  const clauses = [];
  const params = [];

  if (department) {
    clauses.push("department LIKE ?");
    params.push(`%${department}%`);
  }
  if (code) {
    clauses.push("code = ?");
    params.push(code);
  }
  if (search) {
    clauses.push("(code LIKE ? OR name LIKE ? OR description LIKE ?)");
    const term = `%${search}%`;
    params.push(term, term, term);
  }
  if (year !== undefined) {
    clauses.push("year = ?");
    params.push(Number(year));
  }
  if (is_elective !== undefined) {
    clauses.push("is_elective = ?");
    params.push(is_elective === "true" || is_elective === "1" ? 1 : 0);
  }

  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const courses = db.prepare(`SELECT * FROM courses ${where} ORDER BY id`).all(...params);
  res.json(courses);
});

// Get single course
app.get("/courses/:id", (req, res) => {
  const course = db.prepare("SELECT * FROM courses WHERE id = ?").get(req.params.id);
  if (!course) {
    return res.status(404).json({ detail: "Course not found" });
  }
  res.json(course);
});

// Create course (admin-only — see requireAdminSecret)
app.post("/courses", requireAdminSecret, (req, res) => {
  const { name, description, capacity, faculty, department, code, year, is_elective, prerequisite_code } = req.body;
  if (!name || typeof capacity !== "number") {
    return res.status(400).json({ detail: "name and capacity are required" });
  }
  if (prerequisite_code) {
    const prereq = db.prepare("SELECT id FROM courses WHERE code = ?").get(prerequisite_code);
    if (!prereq) {
      return res.status(400).json({ detail: `prerequisite_code '${prerequisite_code}' does not match any existing course` });
    }
  }
  const stmt = db.prepare(
    "INSERT INTO courses (name, description, faculty, department, capacity, enrolled_count, code, year, is_elective, prerequisite_code) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)"
  );
  const info = stmt.run(
    name,
    description || "",
    faculty || null,
    department || null,
    capacity,
    code || null,
    year ?? null,
    is_elective ? 1 : 0,
    prerequisite_code || null
  );
  const course = db.prepare("SELECT * FROM courses WHERE id = ?").get(info.lastInsertRowid);
  logger.info("Course created", course);
  res.status(201).json(course);
});

// Update course (admin-only — see requireAdminSecret)
app.put("/courses/:id", requireAdminSecret, (req, res) => {
  const existing = db.prepare("SELECT * FROM courses WHERE id = ?").get(req.params.id);
  if (!existing) {
    return res.status(404).json({ detail: "Course not found" });
  }
  const { name, description, capacity, faculty, department, year, is_elective, prerequisite_code } = req.body;
  if (capacity !== undefined && (typeof capacity !== "number" || !Number.isFinite(capacity) || capacity < 0)) {
    return res.status(400).json({ detail: "capacity must be a non-negative number" });
  }
  if (prerequisite_code) {
    if (prerequisite_code === existing.code) {
      return res.status(400).json({ detail: "a course cannot be its own prerequisite" });
    }
    const prereq = db.prepare("SELECT id FROM courses WHERE code = ?").get(prerequisite_code);
    if (!prereq) {
      return res.status(400).json({ detail: `prerequisite_code '${prerequisite_code}' does not match any existing course` });
    }
  }
  db.prepare(
    "UPDATE courses SET name = ?, description = ?, faculty = ?, department = ?, capacity = ?, year = ?, is_elective = ?, prerequisite_code = ? WHERE id = ?"
  ).run(
    name ?? existing.name,
    description ?? existing.description,
    faculty ?? existing.faculty,
    department ?? existing.department,
    capacity ?? existing.capacity,
    year ?? existing.year,
    is_elective ?? existing.is_elective,
    prerequisite_code !== undefined ? prerequisite_code || null : existing.prerequisite_code,
    req.params.id
  );
  const updated = db.prepare("SELECT * FROM courses WHERE id = ?").get(req.params.id);
  res.json(updated);
});

// Delete course (admin-only — see requireAdminSecret)
app.delete("/courses/:id", requireAdminSecret, (req, res) => {
  const existing = db.prepare("SELECT * FROM courses WHERE id = ?").get(req.params.id);
  if (!existing) {
    return res.status(404).json({ detail: "Course not found" });
  }
  db.prepare("DELETE FROM courses WHERE id = ?").run(req.params.id);
  res.status(204).send();
});

// Internal: increment enrolled_count if capacity allows (used by Registration Service)
app.post("/courses/:id/enroll", requireInternalSecret, (req, res) => {
  const course = db.prepare("SELECT * FROM courses WHERE id = ?").get(req.params.id);
  if (!course) {
    return res.status(404).json({ detail: "Course not found" });
  }
  if (course.enrolled_count >= course.capacity) {
    logger.warn(`Course ${course.id} is full`);
    return res.status(409).json({ detail: "Course is full" });
  }
  db.prepare("UPDATE courses SET enrolled_count = enrolled_count + 1 WHERE id = ?").run(course.id);
  const updated = db.prepare("SELECT * FROM courses WHERE id = ?").get(course.id);
  res.json(updated);
});

// Internal: decrement enrolled_count, never below 0 (used by Registration Service)
app.post("/courses/:id/unenroll", requireInternalSecret, (req, res) => {
  const course = db.prepare("SELECT * FROM courses WHERE id = ?").get(req.params.id);
  if (!course) {
    return res.status(404).json({ detail: "Course not found" });
  }
  db.prepare(
    "UPDATE courses SET enrolled_count = MAX(enrolled_count - 1, 0) WHERE id = ?"
  ).run(course.id);
  const updated = db.prepare("SELECT * FROM courses WHERE id = ?").get(course.id);
  res.json(updated);
});

app.use((err, req, res, next) => {
  logger.error("Unhandled error", err);
  res.status(500).json({ detail: "Internal server error" });
});

// Only bind a port when run directly (`node server.js` / the Docker CMD) —
// tests `require("./server")` to get the Express app and drive it with
// supertest instead, so it must not also try to listen.
if (require.main === module) {
  app.listen(PORT, () => {
    logger.info(`Course service listening on port ${PORT}`);
  });
}

module.exports = app;
