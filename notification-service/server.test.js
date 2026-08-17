const request = require("supertest");
const app = require("./server");

describe("GET /health", () => {
  it("reports ok", async () => {
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok", service: "notification-service" });
  });
});

describe("POST /notify", () => {
  it("accepts a valid notification and stores it", async () => {
    const res = await request(app).post("/notify").send({ user_id: 1, course_id: 100 });
    expect(res.status).toBe(201);
    expect(res.body.user_id).toBe(1);
    expect(res.body.course_id).toBe(100);
    expect(res.body.type).toBe("course_registration");
    expect(res.body.message).toContain("1");
    expect(res.body.message).toContain("100");
    expect(res.body.receivedAt).toBeTruthy();
  });

  it("honors a custom type and message", async () => {
    const res = await request(app)
      .post("/notify")
      .send({ user_id: 2, course_id: 200, type: "course_unregistration", message: "custom message" });
    expect(res.status).toBe(201);
    expect(res.body.type).toBe("course_unregistration");
    expect(res.body.message).toBe("custom message");
  });

  it("rejects a missing user_id", async () => {
    const res = await request(app).post("/notify").send({ course_id: 100 });
    expect(res.status).toBe(400);
  });

  it("rejects a missing course_id", async () => {
    const res = await request(app).post("/notify").send({ user_id: 1 });
    expect(res.status).toBe(400);
  });

  it("appears in GET /notifications afterwards", async () => {
    const before = await request(app).get("/notifications");
    const beforeCount = before.body.length;

    await request(app).post("/notify").send({ user_id: 3, course_id: 300 });

    const after = await request(app).get("/notifications");
    expect(after.body.length).toBe(beforeCount + 1);
    expect(after.body[after.body.length - 1]).toMatchObject({ user_id: 3, course_id: 300 });
  });
});
