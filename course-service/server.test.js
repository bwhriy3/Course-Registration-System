const fs = require("fs");
const os = require("os");
const path = require("path");
const request = require("supertest");

// db.js reads DB_PATH at module-load time and seed.js only seeds an empty
// table, so each test file needs its own fresh SQLite file *before*
// requiring the app — this gives every test run an isolated, fully-seeded
// (102 real courses) database with no cross-file interference.
const tmpDbPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "course-service-test-")), "course.db");
process.env.DB_PATH = tmpDbPath;
process.env.COURSE_SERVICE_INTERNAL_SECRET = "test-internal-secret";
process.env.COURSE_SERVICE_ADMIN_SECRET = "test-admin-secret";

const app = require("./server");
const ADMIN_SECRET = process.env.COURSE_SERVICE_ADMIN_SECRET;

// Shared helper: course-creation is used throughout as test setup, not just in
// the "POST /courses" describe block below, so it needs to be top-level.
function createCourseAsAdmin(body) {
  return request(app).post("/courses").set("X-Admin-Secret", ADMIN_SECRET).send(body);
}

describe("GET /health", () => {
  it("reports ok", async () => {
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok", service: "course-service" });
  });
});

describe("GET /courses", () => {
  it("returns the full seeded course list", async () => {
    const res = await request(app).get("/courses");
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThan(50);
  });

  it("filters by department when a department query param is given", async () => {
    const all = await request(app).get("/courses");
    const knownDept = all.body[0].department;

    const res = await request(app).get("/courses").query({ department: knownDept });
    expect(res.status).toBe(200);
    expect(res.body.length).toBeGreaterThan(0);
    for (const course of res.body) {
      expect(course.department).toBe(knownDept);
    }
  });

  it("filters by exact code match", async () => {
    const res = await request(app).get("/courses").query({ code: "MATH122" });
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].code).toBe("MATH122");
  });

  it("free-text searches name, code, and description", async () => {
    const res = await request(app).get("/courses").query({ search: "Calculus" });
    expect(res.status).toBe(200);
    expect(res.body.length).toBeGreaterThan(0);
    for (const course of res.body) {
      const haystack = `${course.code} ${course.name} ${course.description}`.toLowerCase();
      expect(haystack).toContain("calculus");
    }
  });

  it("filters by year", async () => {
    const res = await request(app).get("/courses").query({ year: 1 });
    expect(res.status).toBe(200);
    expect(res.body.length).toBeGreaterThan(0);
    for (const course of res.body) {
      expect(course.year).toBe(1);
    }
  });

  it("filters by is_elective", async () => {
    const res = await request(app).get("/courses").query({ is_elective: "true" });
    expect(res.status).toBe(200);
    expect(res.body.length).toBeGreaterThan(0);
    for (const course of res.body) {
      expect(course.is_elective).toBe(1);
    }
  });

  it("combines multiple filters", async () => {
    const res = await request(app).get("/courses").query({ search: "II", year: 1 });
    expect(res.status).toBe(200);
    for (const course of res.body) {
      expect(course.year).toBe(1);
    }
  });
});

describe("GET /courses/:id", () => {
  it("returns a single course", async () => {
    const all = await request(app).get("/courses");
    const target = all.body[0];

    const res = await request(app).get(`/courses/${target.id}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(target.id);
  });

  it("404s for a course that doesn't exist", async () => {
    const res = await request(app).get("/courses/999999");
    expect(res.status).toBe(404);
  });
});

describe("POST /courses", () => {
  it("rejects requests without the admin secret", async () => {
    const res = await request(app).post("/courses").send({ name: "TEST100", capacity: 5 });
    expect(res.status).toBe(403);
  });

  it("rejects requests with the wrong admin secret", async () => {
    const res = await request(app)
      .post("/courses")
      .set("X-Admin-Secret", "wrong-secret")
      .send({ name: "TEST100", capacity: 5 });
    expect(res.status).toBe(403);
  });

  it("creates a course with valid data and the correct admin secret", async () => {
    const res = await createCourseAsAdmin({
      name: "TEST101 - Testing Fundamentals",
      description: "A course about testing.",
      faculty: "Faculty of Engineering",
      department: "Software Engineering",
      capacity: 5,
    });
    expect(res.status).toBe(201);
    expect(res.body.name).toBe("TEST101 - Testing Fundamentals");
    expect(res.body.enrolled_count).toBe(0);
    expect(res.body.capacity).toBe(5);
  });

  it("rejects a missing name", async () => {
    const res = await createCourseAsAdmin({ capacity: 5 });
    expect(res.status).toBe(400);
  });

  it("rejects a non-numeric capacity", async () => {
    const res = await createCourseAsAdmin({ name: "TEST102", capacity: "five" });
    expect(res.status).toBe(400);
  });

  it("creates a course with a valid prerequisite_code", async () => {
    const res = await createCourseAsAdmin({
      name: "TEST103",
      capacity: 5,
      code: "TEST103",
      prerequisite_code: "MATH121",
    });
    expect(res.status).toBe(201);
    expect(res.body.prerequisite_code).toBe("MATH121");
  });

  it("rejects a prerequisite_code that doesn't match any course", async () => {
    const res = await createCourseAsAdmin({
      name: "TEST104",
      capacity: 5,
      code: "TEST104",
      prerequisite_code: "NOPE999",
    });
    expect(res.status).toBe(400);
  });
});

describe("PUT /courses/:id", () => {
  it("rejects requests without the admin secret", async () => {
    const created = await createCourseAsAdmin({ name: "TEST199", capacity: 10 });
    const res = await request(app).put(`/courses/${created.body.id}`).send({ capacity: 20 });
    expect(res.status).toBe(403);
  });

  it("updates an existing course", async () => {
    const created = await createCourseAsAdmin({ name: "TEST200", capacity: 10 });
    const id = created.body.id;

    const res = await request(app)
      .put(`/courses/${id}`)
      .set("X-Admin-Secret", ADMIN_SECRET)
      .send({ capacity: 20 });
    expect(res.status).toBe(200);
    expect(res.body.capacity).toBe(20);
    expect(res.body.name).toBe("TEST200"); // untouched fields are preserved
  });

  it("404s when updating a course that doesn't exist", async () => {
    const res = await request(app)
      .put("/courses/999999")
      .set("X-Admin-Secret", ADMIN_SECRET)
      .send({ capacity: 5 });
    expect(res.status).toBe(404);
  });

  it("rejects a negative capacity", async () => {
    const created = await createCourseAsAdmin({ name: "TEST201", capacity: 10 });
    const res = await request(app)
      .put(`/courses/${created.body.id}`)
      .set("X-Admin-Secret", ADMIN_SECRET)
      .send({ capacity: -1 });
    expect(res.status).toBe(400);
  });

  it("rejects a course being its own prerequisite", async () => {
    const created = await createCourseAsAdmin({ name: "TEST202", capacity: 10, code: "TEST202" });
    const res = await request(app)
      .put(`/courses/${created.body.id}`)
      .set("X-Admin-Secret", ADMIN_SECRET)
      .send({ prerequisite_code: "TEST202" });
    expect(res.status).toBe(400);
  });

  it("rejects a prerequisite_code that doesn't match any course", async () => {
    const created = await createCourseAsAdmin({ name: "TEST203", capacity: 10, code: "TEST203" });
    const res = await request(app)
      .put(`/courses/${created.body.id}`)
      .set("X-Admin-Secret", ADMIN_SECRET)
      .send({ prerequisite_code: "NOPE999" });
    expect(res.status).toBe(400);
  });
});

describe("DELETE /courses/:id", () => {
  it("rejects requests without the admin secret", async () => {
    const created = await createCourseAsAdmin({ name: "TEST299", capacity: 10 });
    const res = await request(app).delete(`/courses/${created.body.id}`);
    expect(res.status).toBe(403);
  });

  it("deletes a course", async () => {
    const created = await createCourseAsAdmin({ name: "TEST300", capacity: 10 });
    const id = created.body.id;

    const del = await request(app).delete(`/courses/${id}`).set("X-Admin-Secret", ADMIN_SECRET);
    expect(del.status).toBe(204);

    const getAfter = await request(app).get(`/courses/${id}`);
    expect(getAfter.status).toBe(404);
  });

  it("404s deleting a course that doesn't exist", async () => {
    const res = await request(app).delete("/courses/999999").set("X-Admin-Secret", ADMIN_SECRET);
    expect(res.status).toBe(404);
  });
});

describe("POST /courses/:id/enroll and /unenroll", () => {
  const SECRET = process.env.COURSE_SERVICE_INTERNAL_SECRET;

  async function createCourse(capacity) {
    const res = await createCourseAsAdmin({ name: "ENR100", capacity });
    return res.body.id;
  }

  it("rejects enroll without the internal secret", async () => {
    const id = await createCourse(2);
    const res = await request(app).post(`/courses/${id}/enroll`);
    expect(res.status).toBe(403);
  });

  it("increments enrolled_count on enroll", async () => {
    const id = await createCourse(2);
    const res = await request(app).post(`/courses/${id}/enroll`).set("X-Internal-Secret", SECRET);
    expect(res.status).toBe(200);
    expect(res.body.enrolled_count).toBe(1);
  });

  it("rejects enroll once the course is at capacity", async () => {
    const id = await createCourse(1);
    await request(app).post(`/courses/${id}/enroll`).set("X-Internal-Secret", SECRET);
    const res = await request(app).post(`/courses/${id}/enroll`).set("X-Internal-Secret", SECRET);
    expect(res.status).toBe(409);
  });

  it("decrements enrolled_count on unenroll, never below zero", async () => {
    const id = await createCourse(2);
    await request(app).post(`/courses/${id}/enroll`).set("X-Internal-Secret", SECRET);

    const res = await request(app).post(`/courses/${id}/unenroll`).set("X-Internal-Secret", SECRET);
    expect(res.status).toBe(200);
    expect(res.body.enrolled_count).toBe(0);

    const res2 = await request(app).post(`/courses/${id}/unenroll`).set("X-Internal-Secret", SECRET);
    expect(res2.status).toBe(200);
    expect(res2.body.enrolled_count).toBe(0);
  });
});
