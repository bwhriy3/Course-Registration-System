// k6 load test for the University Course Registration System.
//
// Exercises two realistic traffic patterns concurrently:
//   1. "browse_courses"  — anonymous GET /courses (course-service), the
//      highest-traffic read path (every student hits this on every page load).
//   2. "register_flow"   — the full cross-service orchestration path:
//      Registration Service -> Auth Service (verify-token) -> Course Service
//      (get + enroll) -> Registration DB insert -> Notification Service.
//      This is the most architecturally interesting path to measure because
//      its latency is the SUM of every hop in the chain.
//
// Run from the repo root with the stack already up (`docker compose up -d`):
//
//   docker run --rm -i --network universitycourseregistrationsystem_default \
//     -v "$PWD/loadtest:/scripts" grafana/k6 run /scripts/registration_load_test.js
//
// Results (p50/p95/throughput per scenario) are written to
// docs/measurements.md after each run — this script itself doesn't persist
// anything, it just prints the k6 summary to stdout.

import http from "k6/http";
import { check, sleep } from "k6";
import { Trend } from "k6/metrics";

const AUTH_URL = "http://auth-service:8001";
const COURSE_URL = "http://course-service:8002";
const REGISTRATION_URL = "http://registration-service:8003";
const COURSE_ADMIN_SECRET = __ENV.COURSE_SERVICE_ADMIN_SECRET || "change-me-admin-secret";

// Custom trends so register/unregister latency is reported separately from
// the blended "http_req_duration" k6 gives you by default.
const registerDuration = new Trend("register_course_duration", true);
const unregisterDuration = new Trend("unregister_course_duration", true);
const browseCoursesDuration = new Trend("browse_courses_duration", true);

export const options = {
  scenarios: {
    browse_courses: {
      executor: "constant-vus",
      exec: "browseCourses",
      vus: 30,
      duration: "20s",
    },
    register_flow: {
      executor: "constant-vus",
      exec: "registerFlow",
      vus: 15,
      duration: "20s",
      startTime: "2s", // let browse traffic ramp up first, then overlap
    },
  },
  // Explicit, testable non-functional targets — not just "should be fast".
  thresholds: {
    browse_courses_duration: ["p(95)<300"],
    register_course_duration: ["p(95)<800"], // higher budget: 5-hop cross-service orchestration
    http_req_failed: ["rate<0.01"],
  },
};

function randomLetters(n) {
  const alphabet = "abcdefghijklmnopqrstuvwxyz";
  let s = "";
  for (let i = 0; i < n; i++) s += alphabet[Math.floor(Math.random() * alphabet.length)];
  return s;
}

// setup() runs once, before any VUs start: creates one high-capacity course
// (so register calls never fail on capacity, which would pollute the latency
// numbers with 409s) and a pool of pre-registered students whose tokens are
// reused across iterations — this keeps bcrypt hashing cost (~100ms+) out of
// the per-iteration register-course measurement, since that's an Auth Service
// cost, not a Registration Service orchestration cost.
export function setup() {
  const courseRes = http.post(
    `${COURSE_URL}/courses`,
    JSON.stringify({
      name: "LOADTEST100 - Load Test Course",
      description: "High-capacity course created by the k6 load test.",
      faculty: "Faculty of Engineering",
      department: "Software Engineering",
      capacity: 1000000,
    }),
    { headers: { "Content-Type": "application/json", "X-Admin-Secret": COURSE_ADMIN_SECRET } }
  );
  if (courseRes.status !== 201) {
    throw new Error(`setup: failed to create load-test course: ${courseRes.status} ${courseRes.body}`);
  }
  const courseId = courseRes.json("id");

  const tokens = [];
  const POOL_SIZE = 20;
  for (let i = 0; i < POOL_SIZE; i++) {
    const email = `loadtest${randomLetters(6)}.student@final.edu.tr`;
    http.post(`${AUTH_URL}/register`, JSON.stringify({ email, password: "pass1234" }), {
      headers: { "Content-Type": "application/json" },
    });
    const loginRes = http.post(`${AUTH_URL}/login`, JSON.stringify({ email, password: "pass1234" }), {
      headers: { "Content-Type": "application/json" },
    });
    tokens.push(loginRes.json("access_token"));
  }

  return { courseId, tokens };
}

export function browseCourses() {
  const res = http.get(`${COURSE_URL}/courses`);
  browseCoursesDuration.add(res.timings.duration);
  check(res, { "browse: status 200": (r) => r.status === 200 });
  sleep(0.2);
}

export function registerFlow(data) {
  const token = data.tokens[__VU % data.tokens.length];
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
  const body = JSON.stringify({ course_id: data.courseId });

  const regRes = http.post(`${REGISTRATION_URL}/register-course`, body, { headers });
  registerDuration.add(regRes.timings.duration);
  check(regRes, { "register: status 201": (r) => r.status === 201 });

  sleep(0.1);

  const unregRes = http.post(`${REGISTRATION_URL}/unregister-course`, body, { headers });
  unregisterDuration.add(unregRes.timings.duration);
  check(unregRes, { "unregister: status 200": (r) => r.status === 200 });

  sleep(0.2);
}
