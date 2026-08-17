import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  login,
  fetchCourses,
  registerForCourse,
  confirmRegistration,
  fetchRegistrationLock,
  advisorApproveRegistration,
} from "./api";

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  };
}

describe("api.js", () => {
  beforeEach(() => {
    global.fetch = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("login posts credentials and returns the parsed body", async () => {
    global.fetch.mockResolvedValueOnce(jsonResponse(200, { access_token: "tok123", role: "student" }));

    const result = await login("ali.kaya@final.edu.tr", "pass1234");

    expect(result).toEqual({ access_token: "tok123", role: "student" });
    const [url, options] = global.fetch.mock.calls[0];
    expect(url).toContain("/login");
    expect(options.method).toBe("POST");
    expect(JSON.parse(options.body)).toEqual({
      email: "ali.kaya@final.edu.tr",
      password: "pass1234",
    });
  });

  it("login throws with the server's detail message on failure", async () => {
    global.fetch.mockResolvedValueOnce(jsonResponse(401, { detail: "Invalid email or password" }));

    await expect(login("ali.kaya@final.edu.tr", "wrong")).rejects.toThrow("Invalid email or password");
  });

  it("fetchCourses hits /courses without a department filter by default", async () => {
    global.fetch.mockResolvedValueOnce(jsonResponse(200, []));
    await fetchCourses();
    const [url] = global.fetch.mock.calls[0];
    expect(url).toMatch(/\/courses$/);
  });

  it("fetchCourses appends a department query param when given one", async () => {
    global.fetch.mockResolvedValueOnce(jsonResponse(200, []));
    await fetchCourses("Software Engineering");
    const [url] = global.fetch.mock.calls[0];
    expect(url).toContain("department=Software%20Engineering");
  });

  it("registerForCourse sends the bearer token and course id", async () => {
    global.fetch.mockResolvedValueOnce(jsonResponse(201, { id: 1, course_id: 5 }));
    await registerForCourse("tok123", 5);

    const [url, options] = global.fetch.mock.calls[0];
    expect(url).toContain("/register-course");
    expect(options.headers.Authorization).toBe("Bearer tok123");
    expect(JSON.parse(options.body)).toEqual({ course_id: 5 });
  });

  it("confirmRegistration posts with no body", async () => {
    global.fetch.mockResolvedValueOnce(jsonResponse(200, { locked: true }));
    const result = await confirmRegistration("tok123");
    expect(result).toEqual({ locked: true });
    const [, options] = global.fetch.mock.calls[0];
    expect(options.method).toBe("POST");
  });

  it("fetchRegistrationLock returns the status payload", async () => {
    global.fetch.mockResolvedValueOnce(jsonResponse(200, { locked: true, status: "pending" }));
    const result = await fetchRegistrationLock("tok123");
    expect(result).toEqual({ locked: true, status: "pending" });
  });

  it("advisorApproveRegistration posts the target user id", async () => {
    global.fetch.mockResolvedValueOnce(jsonResponse(200, { status: "approved" }));
    await advisorApproveRegistration("advisor-tok", 42);

    const [url, options] = global.fetch.mock.calls[0];
    expect(url).toContain("/advisor/approve-registration");
    expect(JSON.parse(options.body)).toEqual({ user_id: 42 });
  });

  it("throws a generic error when the server gives no detail", async () => {
    global.fetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: () => Promise.reject(new Error("not json")),
    });
    await expect(fetchCourses()).rejects.toThrow("Request failed with status 500");
  });
});
