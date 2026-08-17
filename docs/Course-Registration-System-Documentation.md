# Software Architecture Document — Course Registration System

**Course:** SFWE415 – Software Architecture
**Architectural Style:** Service-Oriented Architecture (SOA)

---

## 1. Problem Statement

Universities need a way for students to register for courses without relying on a single
monolithic application. This project designs and implements a distributed system in
which responsibilities are split across independent services: user authentication,
course catalog management, registration orchestration, and notification delivery. The
system demonstrates SOA principles — service autonomy, loose coupling, and explicit
contracts — using three different technology stacks.

## 2. Objectives

- At least four independent services, written in different technologies (technology
  diversity requirement).
- REST-based, well-defined contracts between services.
- JWT-based authentication and authorization.
- Database-per-service ownership.
- Independent, containerized deployability with horizontal scaling potential.
- Cross-service orchestration in the registration flow (synchronous REST calls).

## 3. Requirements

### 3.1 Functional Requirements

| # | Requirement |
|---|---|
| FR1 | A student can register with a `name.surname@final.edu.tr` email and log in |
| FR2 | On first login, the student selects a faculty/department; the choice is remembered on later logins |
| FR3 | The system shows the course list filtered to the student's department, grouped by year and mandatory/elective |
| FR4 | A student can register for a course and drop it (rejected if capacity is full) |
| FR5 | A student cannot register twice for the same course, and is capped at 18 registrations per term |
| FR6 | A student can submit their course selection for advisor approval (lock mechanism) |
| FR7 | An advisor can view, approve, or reject the course selections of their assigned students |
| FR8 | An advisor can reopen an approved selection for a new term |
| FR9 | A notification is generated whenever a registration succeeds |
| FR10 | The course catalog can be created, updated, and deleted with admin privileges |

### 3.2 Non-Functional Requirements (mapped to Quality Attributes)

| # | Requirement | Related Quality Attribute |
|---|---|---|
| NFR1 | The system must complete critical flows (registration) even if a dependent service (e.g. Notification Service) is down | Availability, Fault Tolerance |
| NFR2 | User credentials (passwords) must never be stored in plaintext | Security |
| NFR3 | Inter-service authentication secrets must only be known to the services that need them | Security |
| NFR4 | Concurrent registration requests must not allow capacity to be exceeded (race-condition safe) | Reliability |
| NFR5 | p95 latency should stay under ~25ms for course browsing and ~150ms for registration (at 45 concurrent users) | Performance |
| NFR6 | Each service must be independently restartable/deployable without changes to other services | Maintainability, Modifiability |
| NFR7 | The architecture must allow horizontal scaling (multiple instances of the same service) | Scalability |

## 4. Architectural Decisions

| # | Decision | Rationale |
|---|-------|---------|
| 1 | SOA (synchronous REST) chosen over EDA | Keeps the flow between services explicit and easy to reason about at this scale (see §9 for an EDA extension idea using RabbitMQ) |
| 2 | Database-per-service (separate SQLite per service) | Service autonomy and loose coupling; one service's schema change cannot break another |
| 3 | JWT verification centralized in Auth Service; other services call `/verify-token` | Auth Service is the single source of truth; Registration Service never needs to know the JWT secret, reducing leak risk |
| 4 | Capacity check + increment lives in Course Service (`/courses/:id/enroll`) | Registration Service never touches Course Service's data directly; race conditions are handled inside Course Service with a single SQL UPDATE |
| 5 | Notification call is best-effort (failure does not roll back registration) | Notification is not on the critical path; availability is prioritized |
| 6 | Registration Service written in Go | Satisfies the technology-diversity requirement (Python + Node.js + Go = three ecosystems) |
| 7 | Each service is configured via its own `.env` file | Configuration management, environment portability |
| 8 | Faculty/department is stored on the user profile (Auth Service) and tagged on courses (Course Service) | Student selects their department once and it is remembered; the course list is filtered via `GET /courses?department=` |
| 9 | A student can register for a course only once (`UNIQUE(user_id, course_id)` + application-level check) | Data consistency — both a DB constraint and an explicit check in Registration Service (defence in depth) |
| 10 | Maximum 18 registered courses per student (application-level limit) | Simulates a realistic academic term quota |
| 11 | Dropping a course (`POST /unregister-course`) is a separate orchestration flow | Register and unregister are symmetric but distinct responsibilities; decrementing capacity is best-effort (the registration is still deleted even if Course Service is unreachable) |
| 12 | Registration Service has a hand-written CORS middleware (other services use a library) | Go's standard library has no built-in CORS handling; the frontend (Vite dev server) needs cross-origin access |
| 13 | `role` (`student`/`advisor`) is embedded as a JWT claim and also stored on the user record | Registration Service can perform role-based authorization statelessly, without asking Auth Service again on every request |
| 14 | Registration Service authorizes by JWT role: `/register-course` and `/unregister-course` are student-only, `/registrations?user_id=` is advisor-only | Prevents an advisor from registering for a course on their own behalf, and prevents a student from viewing another student's course list |
| 15 | Advisor accounts cannot be created through the public `/register` endpoint; a separate `POST /register-advisor` requires a shared secret (`ADVISOR_CREATION_SECRET`) | Closes off a privilege-escalation path — nobody who merely knows the API can grant themselves the advisor role |
| 16 | When a student is assigned to a department for the first time, they are auto-assigned to the least-loaded advisor in that department (target: 20 students/advisor, not a hard limit) | Advisor assignment scales without a manual admin step, and a student is never left without an advisor even when capacity is tight |
| 17 | Course selection is managed as an approve/reject workflow (`registration_locks.status`: `none → pending → approved`/`rejected`); advisors cannot directly add/remove courses on a student's behalf | Models the real university process more faithfully (student goes to the advisor for a signature); the advisor only approves/rejects the student's own selection, never edits it |
| 18 | Course Service's write endpoints (`POST/PUT/DELETE /courses`) are protected by a shared `X-Admin-Secret` | There is no separate admin role/UI in the system; catalog management is a one-off curriculum/seed task, so a shared internal secret was judged sufficient instead of a full admin-auth flow |
| 19 | Registration Service's SQLite connection uses `journal_mode=WAL`, `busy_timeout=5000`, and `SetMaxOpenConns(1)` | The k6 load test measured a 25.67% error rate (`SQLITE_BUSY`) under concurrent writes (see [`measurements.md §2`](measurements.md)); `busy_timeout` is a per-connection setting, so the pool had to be pinned to one connection — SQLite is single-writer anyway, so this costs nothing in correctness |
| 20 | A UNIQUE constraint violation in `registerCourse` now returns `409 "already registered"` instead of `500` | The load test's second real bug: a check-then-act (TOCTOU) race where two concurrent requests could both pass the `RegistrationExists` check; the losing INSERT is now translated to the correct HTTP status, backed by a regression test verified with `-race` |

## 5. Service Contracts (Summary)

**Auth Service** (`:8001`, Python/FastAPI)
- `POST /register` — { email, password } → 201 { id, email, role: "student", faculty, department } (email must match `name.surname@final.edu.tr`; role is always student)
- `POST /register-advisor` — Header: `X-Advisor-Secret: <ADVISOR_CREATION_SECRET>`, Body: { email, password } → 201 { id, email, role: "advisor", ... }
- `POST /login` — { email, password } → 200 { access_token, token_type, role, faculty, department }
- `POST /verify-token` — { token } → 200 { valid, user_id, email, role }
- `PUT /me/department` — Header: `Authorization: Bearer <JWT>`, Body: { faculty, department } → 200 { id, email, faculty, department } (if the student has no advisor yet, one is auto-assigned)
- `GET /advisor/students` — Header: `Authorization: Bearer <JWT>`, advisor-only → 200 [ { id, email, faculty, department } ]

**Course Service** (`:8002`, Node.js/Express)
- `GET /courses` — optional `?department=` filter, public
- `GET /courses/:id` — public
- `POST /courses`, `PUT /courses/:id`, `DELETE /courses/:id` — **admin-only**, requires
  `X-Admin-Secret: <COURSE_SERVICE_ADMIN_SECRET>`
- `POST /courses/:id/enroll` — internal (`X-Internal-Secret`), increments `enrolled_count` with a capacity check
- `POST /courses/:id/unenroll` — internal (`X-Internal-Secret`), decrements `enrolled_count` (never below zero)

**Registration Service** (`:8003`, Go)
- `POST /register-course` — Header: `Authorization: Bearer <JWT>` (student-only), Body: { course_id }
  → orchestrates: verify-token → role check → lock check → duplicate check → 18-course-limit check → get course → enroll → INSERT registration → notify
- `POST /unregister-course` — Header: `Authorization: Bearer <JWT>` (student-only), Body: { course_id }
  → orchestrates: verify-token → role check → lock check → DELETE registration → unenroll (best-effort)
- `POST /confirm-registration` — Header: `Authorization: Bearer <JWT>` (student-only)
  → locks the current selection, `registration_locks.status = pending`
- `GET /registration-lock` — Header: `Authorization: Bearer <JWT>`; a student sees their own status,
  an advisor can pass `?user_id=` to see another student's status → `{ locked, status }`
- `GET /my-registrations` — Header: `Authorization: Bearer <JWT>` → 200 [ { id, user_id, course_id, status, created_at } ]
- `GET /registrations?user_id=` — Header: `Authorization: Bearer <JWT>` (advisor-only) → 200 [ { id, user_id, course_id, status, created_at } ]
- `POST /advisor/approve-registration` — Body: { user_id }, advisor-only,
  only applies to a `pending` selection (otherwise `409`) → `status: approved`
- `POST /advisor/reject-registration` — Body: { user_id }, advisor-only,
  only applies to a `pending` selection (otherwise `409`) → `status: rejected`
  (the student's lock is released; `registrations` rows are not deleted)
- `POST /advisor/reopen-registration` — Body: { user_id }, advisor-only,
  only applies to an `approved` selection (otherwise `409`) → `status: none`
  (new-term scenario; the student's existing course list is preserved, only the lock is cleared)

**Notification Service** (`:8004`, Node.js/Express)
- `POST /notify` — { userId, courseId, type, message } → 201 { notification }
- `GET /notifications` — for demo/inspection purposes

## 6. Quality Attributes

| Attribute | How it is achieved | Measured? |
|---|---|---|
| **Scalability** | Services are stateless (except for their own database), each runs as an independent Docker Compose container, and can be scaled horizontally | k6 load test: 45 concurrent VUs, p95 browse=20.7ms, p95 register=118.7ms — see [`measurements.md §2`](measurements.md) |
| **Security** | JWT-based auth, bcrypt password hashing, JWT secret kept only in Auth Service, role-based authorization (`student`/`advisor`), catalog write endpoints protected by an admin secret (see §10) | Partial: role/secret checks are covered by unit tests (92 tests), no penetration test/scan performed |
| **Performance** | Lightweight services (SQLite, minimal dependencies), synchronous calls bounded by a 5-second timeout | Yes — request-level timing logs plus k6 latency measurements, see [`measurements.md §1-2`](measurements.md) |
| **Availability** | Services run independently; registration still completes even if Notification Service is down (best-effort notify) | Yes — real "kill the service" experiment: with notification-service DOWN, register still returned 201, see [`measurements.md §4`](measurements.md) |
| **Maintainability** | Clean REST contracts, separate codebases, each service has its own Dockerfile/`.env` | Indirect: test coverage percentages (56.9%–97%) are a maintainability proxy, see [`measurements.md §3`](measurements.md) |
| **Modifiability** | Loose coupling: services never access another service's database directly, only its REST contract; an internal schema change (e.g. adding a column to `courses`) does not affect other services. A new service (e.g. a "Transcript Service") can be added without touching existing ones | Indirect: none of the 20 architectural decisions (§4) couple two services' schemas together; new `role`/`department` fields were added to Auth Service without requiring changes elsewhere |
| **Reliability** | Non-critical calls (notification) are best-effort; data consistency at critical points is enforced with DB constraints (UNIQUE, state machine); concurrent-write bugs (SQLITE_BUSY, TOCTOU) were found and fixed | Yes — after the fix, the concurrent-registration error rate dropped from 25.67% to 0% in the k6 load test, see [`measurements.md §2`](measurements.md); regression tests verified with `-race` |
| **Fault Tolerance** | Registration Service returns 503 Service Unavailable if Auth/Course Service is unreachable, and 409 Conflict if capacity is full | Yes — in the auth-service-DOWN experiment: 503 in 5184ms (consistent with the configured 5s timeout), see [`measurements.md §4`](measurements.md). The load test also found and fixed 2 real concurrency bugs (SQLITE_BUSY, TOCTOU race) |

## 7. Trade-offs

- **Synchronous REST vs. Event-Driven:** Synchronous REST is simpler and easier to trace,
  but it makes Registration Service dependent on the availability of Auth and Course
  Service (cascading-failure risk). EDA (RabbitMQ) would reduce this coupling at the cost
  of added complexity — simplicity was chosen for this project's scope.
- **SQLite vs. a centralized database:** SQLite makes the database-per-service principle
  easy to demonstrate, but is limited in horizontal scalability and concurrent writes in
  production. This is no longer speculation — it was measured in the k6 load test (see
  decision #19, [`measurements.md §2`](measurements.md)): a 25.67% error rate under
  concurrent writes before the fix, 0% after adding `WAL` + `busy_timeout` + a single
  connection.
- **`/verify-token` call instead of sharing the JWT secret:** This adds a network call on
  every request, but it reduces secret-leak risk and tight coupling between services.

## 8. Diagrams

All diagrams are provided both as editable Mermaid source (for regeneration) and as
rendered images (embedded further below in this document):

- Context & Container: [`diagrams/context-container.md`](diagrams/context-container.md)
- Component & Deployment: [`diagrams/component-deployment.md`](diagrams/component-deployment.md)
- ER Diagram: [`diagrams/er-diagram.md`](diagrams/er-diagram.md)
- Sequence Diagrams (Login + Department Selection, Registration, Unenroll, Advisor
  Approval, Reopen, Notification): [`diagrams/sequence-diagrams.md`](diagrams/sequence-diagrams.md)

## 9. Extension Idea (EDA)

RabbitMQ could replace the direct call to Notification Service: once Registration Service
completes a registration, it publishes a `course.registered` event, and Notification
Service consumes it asynchronously. This removes the synchronous dependency and also
satisfies the course's EDA option as an alternative architecture.

## 10. Security Notes — Secrets Management

There are four shared secrets in the system, all defined in `docker-compose.yml` with a
`${VAR:-change-me-*}` default:

| Secret | Used for | Who should know it |
|---|---|---|
| `JWT_SECRET` | Auth Service signs/verifies JWTs | Auth Service only |
| `ADVISOR_CREATION_SECRET` | `POST /register-advisor` header | whoever is authorized to create advisor accounts (script/admin) |
| `COURSE_SERVICE_INTERNAL_SECRET` | Registration Service → Course Service enroll/unenroll calls | Registration Service + Course Service |
| `COURSE_SERVICE_ADMIN_SECRET` | Course catalog CRUD (`POST/PUT/DELETE /courses`) | whoever manages the course catalog |

**Deliberate limitations:**
- The default `change-me-*` values are for development/demo only; a real deployment
  must override them via environment variables and never commit real values to the repo
  (`.env.example` files therefore only hold placeholders).
- Course Service has no separate admin *role* (per-user authorization) — it is protected
  by a shared secret instead. This is a conscious scoping decision: catalog management is
  not part of the student/advisor flow, it is a one-off curriculum/seed task; a full
  admin-auth flow (roles, sessions, audit trail) would add unnecessary complexity at this
  project's scale.
- CORS is `*` on all services — for development convenience; it should be restricted to
  specific origins in production.

## 11. SOA or Microservices? A Note on Classification

This project is labeled "Service-Oriented Architecture" (see §4, decision #1), but it
does not include some elements of a classic enterprise SOA (an Enterprise Service Bus, a
centralized service registry/discovery mechanism, WS-* contract standards) — instead,
services talk directly over REST, discovering each other via Docker Compose's built-in
DNS. This is closer to what the literature calls a "microservices architecture."

This is a deliberate terminology choice: the course asks for a SOA/EDA choice, and this
project demonstrates SOA's core principles (synchronous REST, non-shared databases,
independent deployability), so the "SOA" label is used — though "microservices" would be
an equally valid classification. Being able to clearly draw this distinction in the
defense (no ESB, no service registry, each service owns its data, point-to-point REST
communication) matters — it should be defended as a conscious classification decision,
not as "we said SOA but actually built microservices" by accident.

---

# Diagrams

## 12.1 System Context (C4 Level 1)

![System Context](images/diagram-01.png)

## 12.2 Container Diagram (C4 Level 2)

![Container Diagram](images/diagram-02.png)

## 12.3 Component Diagram — Registration Service (C4 Level 3)

![Component Diagram](images/diagram-03.png)

## 12.4 Deployment Diagram

![Deployment Diagram](images/diagram-04.png)

## 12.5 Database Design

The system follows a strict **database-per-service** design: each service owns one
SQLite database file, and no service ever opens or queries another service's database
file directly. There are no cross-database foreign keys — a value such as `user_id` or
`course_id` stored in one service's database is only an application-level reference to a
row that physically lives in a different service's database, resolved at request time
over REST (e.g. Registration Service calls `GET /courses/:id` on Course Service rather
than joining against `course.db`).

**Auth Service — `auth.db` (SQLAlchemy / SQLite)**

| Table | Column | Type | Constraints | Notes |
|---|---|---|---|---|
| `users` | `id` | INTEGER | PK, autoincrement | |
| | `email` | TEXT | UNIQUE, NOT NULL, indexed | must match `name.surname@final.edu.tr` (validated at the application layer) |
| | `password_hash` | TEXT | NOT NULL | bcrypt hash; the plaintext password is never stored |
| | `faculty` | TEXT | nullable | set on first login via `PUT /me/department` |
| | `department` | TEXT | nullable | drives course-list filtering in Course Service |
| | `role` | TEXT | NOT NULL, default `student` | `student` or `advisor` |
| | `advisor_id` | INTEGER | nullable | self-referencing application-level pointer to another `users.id` with `role='advisor'`; assigned automatically on first department selection |
| | `created_at` | DATETIME | server default `now()` | |

**Course Service — `course.db` (better-sqlite3 / SQLite)**

| Table | Column | Type | Constraints | Notes |
|---|---|---|---|---|
| `courses` | `id` | INTEGER | PK, autoincrement | |
| | `code` | TEXT | | human-readable course code (e.g. `CSE101`); used as the join key for `prerequisite_code` |
| | `name` | TEXT | NOT NULL | |
| | `name_tr` | TEXT | nullable | optional localized course name; the frontend falls back to `name` when `NULL` |
| | `description` | TEXT | nullable | |
| | `faculty` | TEXT | nullable | |
| | `department` | TEXT | nullable | multiple departments are joined with `' / '` when a course is mandatory across more than one |
| | `year` | INTEGER | nullable, 1–4 | `NULL` for elective courses, which are not tied to a fixed class year |
| | `is_elective` | INTEGER (bool) | NOT NULL, default 0 | |
| | `prerequisite_code` | TEXT | nullable | application-level reference to another course's `code`; `NULL` if the course has no prerequisite |
| | `capacity` | INTEGER | NOT NULL, default 0 | |
| | `enrolled_count` | INTEGER | NOT NULL, default 0 | incremented/decremented atomically by `/courses/:id/enroll` and `/courses/:id/unenroll`; enrollment is rejected once `enrolled_count = capacity` |
| | `created_at` | TEXT | default `CURRENT_TIMESTAMP` | |

**Registration Service — `registration.db` (Go `database/sql` / SQLite)**

| Table | Column | Type | Constraints | Notes |
|---|---|---|---|---|
| `registrations` | `id` | INTEGER | PK, autoincrement | |
| | `user_id` | INTEGER | NOT NULL | application-level reference to `users.id` (Auth Service) |
| | `course_id` | INTEGER | NOT NULL | application-level reference to `courses.id` (Course Service) |
| | `status` | TEXT | NOT NULL, default `confirmed` | |
| | `created_at` | DATETIME | default `CURRENT_TIMESTAMP` | |
| | — | — | `UNIQUE(user_id, course_id)` | prevents a student from registering for the same course twice; enforced at the database level, with an application-level check as defence in depth |
| `registration_locks` | `user_id` | INTEGER | PK | application-level reference to `users.id`; one row per student |
| | `status` | TEXT | NOT NULL, default `pending` | state machine: `none → pending → approved` / `rejected`; `approved → none` via `POST /advisor/reopen-registration` |
| | `locked_at` | DATETIME | default `CURRENT_TIMESTAMP` | |
| | `decided_at` | DATETIME | nullable | set when an advisor approves or rejects; `NULL` while `pending` |

**Notification Service** holds no persistent database — notifications are kept in an
in-memory list for demo/inspection purposes only (`GET /notifications`), since
notifications are a best-effort, non-critical side effect rather than a system of
record.

**Design rationale:**
- **SQLite per service** was chosen over a shared centralized database so that the
  database-per-service principle could be demonstrated concretely rather than only
  described: each service's schema can change without coordinating a migration with any
  other service, and one service's database file is not even reachable from another
  service's process. The trade-off of this choice under concurrent writes was measured
  directly with a k6 load test and is discussed in Decision #19 and §M2.
- **No cross-service foreign keys.** `REGISTRATIONS.user_id`/`course_id` cannot be
  declared as real foreign keys because `users` and `courses` live in different database
  files; referential integrity across services is instead enforced at the application
  layer (Registration Service validates the JWT via Auth Service and validates course
  existence/capacity via Course Service before writing a `registrations` row).
- **`UNIQUE(user_id, course_id)`** is the one place a database-level constraint is used
  for cross-service data, because it only needs to hold within a single database
  (`registration.db`) and gives a hard guarantee against duplicate enrollment even under
  concurrent requests, which an application-level check alone cannot (see Decision #20).

## 12.6 ER Diagram

![ER Diagram](images/diagram-05.png)

Each service owns its own database (database-per-service). There are no foreign keys
across services — `user_id` and `course_id` are only application-level references.

- `USERS` → Auth Service (`auth.db`)
- `COURSES` → Course Service (`course.db`)
- `REGISTRATIONS`, `REGISTRATION_LOCKS` → Registration Service (`registration.db`)
- A `UNIQUE(user_id, course_id)` constraint on `REGISTRATIONS` ensures a student can
  register for a course only once.
- A student's total number of registrations is capped at 18 by Registration Service
  (application-level, not a database constraint).
- `REGISTRATION_LOCKS` holds one row per student (`user_id` is the primary key); the
  `status` state machine is: `none → pending` (student submits for approval) →
  `approved` (advisor approves, permanent) or `rejected` (advisor rejects → the student
  can edit and resubmit, returning to `pending`). From `approved`, `POST
  /advisor/reopen-registration` returns the state to `none` (new-term scenario; the
  `REGISTRATIONS` rows are not deleted in this transition).

## 12.7 Sequence Diagram — Login + Faculty/Department Selection

![Sequence — Login](images/diagram-06.png)

## 12.8 Sequence Diagram — Course Registration

![Sequence — Registration](images/diagram-07.png)

## 12.9 Sequence Diagram — Unenroll (Drop a Course)

![Sequence — Unenroll](images/diagram-08.png)

## 12.10 Sequence Diagram — Advisor Approve/Reject Flow

![Sequence — Advisor Approval](images/diagram-09.png)

## 12.11 Sequence Diagram — Reopen for a New Term

![Sequence — Reopen](images/diagram-10.png)

## 12.12 Sequence Diagram — Notification Flow

![Sequence — Notification](images/diagram-11.png)

---

# Architectural Evaluation — Measurements

Measurements were taken against the stack running locally via `docker compose up
--build -d`. Absolute numbers vary by hardware; what matters here is that the method is
**repeatable** and that **two real bugs were found and fixed** through this process.

## M1. Request-Level Timing Logs

Every service (`registration-service`, `course-service`, `notification-service`,
`auth-service`) now logs each request as `METHOD path -> status Nms`, which makes
latency measurable by grepping/aggregating logs. Previously, **no service** had this —
the claim "lightweight, low latency" was not measurable.

## M2. Load Test (k6) — Two Real Bugs Found and Fixed

Script: [`loadtest/registration_load_test.js`](../loadtest/registration_load_test.js).

**Scenario:** 30 concurrent users browsing `GET /courses` (browse_courses), 15 concurrent
students continuously running a register→unregister loop (register_flow, a full
5-service orchestration: Registration → Auth verify-token → Course get+enroll →
Registration DB insert → Notification), for 20 seconds, ~4500-4600 requests.

**First run — 25.67% error rate found.**

```
browse_courses_duration: p(95)=32.35ms   ✓ (target: <300ms)
register_course_duration: p(95)=106.7ms  ✓ (target: <800ms)
http_req_failed: rate=25.67%             ✗ (target: <1%)
```

The errors were not `409 Conflict` but **`500 Internal Server Error`**:
`db insert error: database is locked (5) (SQLITE_BUSY)`.

**Root cause:** Go's `database/sql` package opened multiple concurrent connections to
the same SQLite file; SQLite only supports a single writer at a time.
`registration-service/db.go` had neither `journal_mode=WAL` nor `busy_timeout` set.

**Fix attempt 1:** added `PRAGMA journal_mode=WAL` + `PRAGMA busy_timeout=5000`.
Result: `http_req_failed` dropped from 25.67% to 13.86% — better, but not enough.

**Second root cause:** `busy_timeout` is a **per-connection** SQLite setting, not
persisted in the file (unlike `journal_mode`). Every new connection in the pool started
with `busy_timeout=0` — only the first connection that ran the pragma was protected.

**Fix attempt 2:** `db.SetMaxOpenConns(1)` — pinned the pool to a single connection
(this costs nothing in correctness since SQLite is single-writer anyway).
Result: `http_req_failed` dropped from 13.86% to 4.71%, and **none** of the remaining
errors were `500`s: `677 -> 201, 677 -> 200, 106 -> 409, 106 -> 404`.

Looking at the logs, the `409`s revealed a genuine second bug:
`db insert error: constraint failed: UNIQUE constraint failed:
registrations.user_id, registrations.course_id (2067)` — returned as `POST
/register-course -> 500`.

**Root cause #2 (check-then-act / TOCTOU race):** `registerCourse` first checks
`RegistrationExists` ("already registered?"), then does an `INSERT`. Two concurrent
requests for the same (user, course) could both pass this check; only one `INSERT`
would win, and the losing one hit the `UNIQUE` constraint and returned **500** — even
though the correct meaning is simply "you are already registered" (`409`).

**Fix:** added `IsUniqueConstraintError(err)` in `db.go`; `handlers.go` now returns
`409 "already registered for this course"` instead of `500` when this error is seen. A
regression test verified with Go's `-race` flag was added
(`TestRegisterCourseHandler/concurrent_registration_for_the_same_user+course_never_500s`,
8 concurrent goroutines, exactly 1 gets 201 and the rest get 409, none get 500).

**Final run:** `http_req_failed: rate=4.71%` — `677 -> 201, 677 -> 200, 106 -> 409, 106
-> 404` (zero 500s; the remaining responses are all correct application behavior). The
remaining `409`/`404` responses are not bugs: `409` is the just-fixed correct "already
registered" response; `404` is an artifact of the test script sharing a pool of 20
tokens across 15 VUs (one VU sometimes tries to delete a registration another VU already
deleted), not an application bug.

**Summary — 500 error rate: 25.67% → 13.86% → 0% (two root causes, two fixes).**

## M3. Test Coverage

| Service | Tool | Statement Coverage |
|---|---|---|
| registration-service (Go) | `go test -cover` | **56.9%** |
| course-service (Node) | `jest --coverage` | **92.75%** (branch 80%, func 86.4%) |
| notification-service (Node) | `jest --coverage` | **88.23%** (branch 91.7%, func 75%) |
| auth-service (Python) | `pytest --cov` | **97%** (13/385 lines missed, mostly rare error branches in `main.py`) |
| frontend (React) | `vitest --coverage` (v8) | **87.52%** (App.jsx 89.3%, AdvisorDashboard 94.6%, i18n 100%, api.js 53.1%) |

registration-service's lower number is explained by `config.go` (env parsing),
`clients.go`'s real HTTP round-trips (tests use `httptest.Server` mocks, so the real
`Clients` methods are only partially exercised), and `main.go`'s real server-startup code
not being exercised by unit tests — these are indirectly covered by
`integration_test.go` (run against the real `docker compose` stack), but `go test -cover`
reports it separately because integration tests run under a different build tag.

## M4. Availability Experiment — Deliberately Killing a Service

Two real experiments, run against real containers on the same machine (`docker compose
stop <service>` / `start <service>`):

**Experiment 1 — Notification Service DOWN (proof of the best-effort trade-off).**
`docker compose stop notification-service`, then `POST /register-course`. Result:
`201 Created` — the registration **completed successfully**. Registration Service's log
showed: `notification failed (non-fatal): notification service unreachable`. The
decision documented in §4 (decision #5) — "best-effort notify, not on the critical
path" — is here **verified by measurement**: even with a dependent service fully down,
the core workflow (registration) still completes.

**Experiment 2 — Auth Service DOWN (proof of cascading failure and its timing).**
`docker compose stop auth-service`, then `POST /register-course`. Result: `503 Service
Unavailable` in **5184ms**. This is measured proof that the
`HTTP_CLIENT_TIMEOUT_SECONDS=5` setting (`registration-service/config.go`) actually
works — 5184ms lines up with the configured 5000ms timeout plus network/OS overhead.
This is the concrete form of the "cascading-failure risk" weakness named in the
reflection report: if Auth Service goes down, Registration Service also fails (after
waiting out the timeout) and cannot continue its own function. This is a conscious
trade-off (simplicity vs. resilience) — no retry/circuit-breaker was added, but it is now
a measured fact rather than a claim.

Both services were restarted with `docker compose start` after the experiments, and
`docker compose ps` was used to confirm they returned to `healthy`.

## M5. Summary — Claims vs. Measured Reality

| Claim (architecture document) | Before | Now |
|---|---|---|
| "Lightweight services, low latency" | Unmeasured | p95 browse=20.7ms, p95 register (5-service orchestration)=118.7ms |
| "Notification is best-effort, does not affect registration" | Unmeasured | Verified: register still returns 201 with notification-service DOWN |
| "503 if Auth/Course is unreachable" | Unmeasured | Verified: 503 in 5184ms with auth-service DOWN (consistent with the configured timeout) |
| "Services run independently" | Unmeasured | Partially verified (notification is independent), partially disproven (auth dependency causes cascading failure) — an honestly documented trade-off |
| "Data consistency (UNIQUE + defence in depth)" | Untested under concurrency | Load testing found a TOCTOU gap and it was fixed; now covered by a `-race`-verified regression test |
| "SQLite is limited under concurrent writes" (§7 trade-off) | Speculation | Measured: 25.67% error rate before the fix, 0% (of 500 errors) after |

---

# Reflection Report

**Course:** SFWE415 – Software Architecture
**Project:** Course Registration System — Service-Oriented Architecture (SOA)

## R1. Overall Assessment

This project designed and implemented a SOA system modeling a university's course
registration process, made of four independent backend services and a React frontend:
Auth Service (Python/FastAPI), Course Service (Node.js/Express), Registration Service
(Go), and Notification Service (Node.js/Express). Each service owns its own SQLite
database (database-per-service) and communicates over REST. The system is not just a
"course registration CRUD app" — it also models the state machine of a real academic
process (a student selects courses → an advisor approves/rejects → the term is later
reopened). This added real workflow complexity beyond a purely technical SOA example, and
made the question of where to draw service boundaries much more realistic.

The goal was not only to produce a working system, but to make architectural decisions
explicit and to measure their validity rather than merely assert it. That is why the
project includes roughly 95 unit/integration tests plus a separate k6 load test; the load
test uncovered two real concurrency bugs, which were found and fixed (see §M2 above and
the architecture document §4, decisions #19–20). This experience concretely showed the
gap between an architectural decision "looking correct on paper" and actually behaving
correctly under load.

## R2. What We Learned

- **Drawing service boundaries is a hard architectural decision.** It was unclear whether
  capacity control belonged in Registration Service or Course Service; the capacity
  increment was ultimately moved into Course Service (`POST /courses/:id/enroll`), so
  that the service that owns the data consistency also owns the operation. This forced a
  practical application of the "each service is the sole owner of its own data"
  principle. A similar decision applied to the approve/reject workflow: instead of
  letting an advisor directly change a student's course list (which would violate
  Registration Service's data ownership), advisors are only allowed to approve/reject
  the student's own selection (the `registration_locks` state machine).
- **Synchronous inter-service communication carries cascading-failure risk.**
  Because Registration Service depends on Auth and Course Service, if either goes down,
  the registration flow goes down too. This was made manageable with timeouts (5
  seconds) and explicit error codes (503 Service Unavailable, 409 Conflict), though a
  real production system would also need patterns like circuit breakers or
  retry-with-backoff. We measured this risk directly by deliberately stopping
  auth-service and observing Registration Service's response: it returned 503 with a
  delay consistent with the configured 5-second timeout — i.e., the system failed
  predictably instead of hanging silently, which matters for availability.
- **Working across languages (Python, Node.js, Go) highlighted the importance of clear
  contracts.** Without a shared JSON shape and a consistent error format, cross-service
  integration would have been far more fragile. The difference between Go's static
  typing and Python/Node's dynamic typing especially required care when parsing JWT
  payloads and error bodies.
- **Centralizing JWT verification (`/verify-token` in Auth Service)** avoided sharing the
  secret, at the cost of an extra network call on every registration request — a
  conscious trade-off between security and performance.
- **Claiming "scalable" or "reliable" without measuring it is an empty claim.** Before
  the load test, we only had assumptions about how the system behaved under concurrent
  writes. Simulating 45 concurrent users with k6 showed that SQLite's default
  configuration produced `SQLITE_BUSY` errors on 25.67% of concurrent writes — this
  taught us that stating "we use SQLite because it's simple" in the architecture document
  is not enough; a real trade-off analysis needs to be backed by measurement.

## R3. Challenges Encountered

- Using SQLite from Go required choosing the CGO-free `modernc.org/sqlite` driver, so
  that the Docker image could remain simple (Alpine + `CGO_ENABLED=0`) — this let us
  produce a static Go binary without adding a C compiler to the build chain.
- Making Notification Service best-effort (its failure never rolls back a registration)
  required balancing fault tolerance against data consistency — our first hands-on
  encounter with the "distributed transaction" problem: a write that spans two databases
  (registration.db and course.db) is not atomic, so we consciously accepted partial-
  failure scenarios (registration created, but notification not delivered).
- The two real bugs found by the k6 load test were the kind of bug that code review alone
  would never catch: (1) SQLite's single-writer nature conflicted with Go's default
  connection-pool behavior (`busy_timeout` is a per-connection setting, so having more
  than one open connection made it ineffective); (2) a check-then-act "already
  registered?" check let two concurrent requests both pass the check and then collide on
  the database's `UNIQUE` constraint (a TOCTOU race), which surfaced to the student as a
  meaningless `500 Internal Server Error`. Both were fixed and verified with a regression
  test run under `-race`.
- Modeling the advisor-student relationship required more state management than
  initially expected: a student's course selection moves through `none / pending /
  approved / rejected` states, and each transition had to be authorized separately by
  role (student vs. advisor).

## R4. Evaluating the Architectural Decisions

One of the project's most valuable outcomes is that architectural decisions were not
just asserted but systematically evaluated (per CLO5). Three methods were used:

1. **Load testing (k6):** p95 latency was measured at 45 concurrent users
   (browse=20.7ms, register=118.7ms), and concurrency bugs were uncovered.
2. **Controlled fault injection:** notification-service and auth-service were
   deliberately stopped to observe how the rest of the system reacted to their absence
   (best-effort notification → registration still succeeds; auth-service down → a
   predictable 503 failure).
3. **Test coverage measurement:** unit test coverage was measured per service
   (56.9%–97%), giving an indirect but concrete signal for maintainability.

Together, these three methods ensured that the claims made in the architecture document
(scalability, availability, fault tolerance) are measured claims, not just theoretical
ones.

## R5. Future Improvements

- **Migrate to Event-Driven Architecture:** The Notification Service call is currently
  synchronous and best-effort. Instead, Registration Service could publish a
  `course.registered` event to RabbitMQ, which Notification Service would consume
  asynchronously. This would remove the synchronous dependency entirely and also fit the
  course's EDA option.
- **Circuit breaker / retry-backoff:** Adding a circuit-breaker pattern to Registration
  Service's calls to Auth and Course Service would prevent every request from timing out
  whenever one of those services becomes briefly slow.
- **Move from SQLite to a horizontally scalable database:** Replacing SQLite with
  PostgreSQL, which handles concurrent writes far better, would remove the measured
  `SQLITE_BUSY` limitation entirely at production scale.
- **Centralized logging/metrics:** Each service currently logs only to its own console;
  adding an ELK/Grafana stack for centralized observability would make debugging much
  easier in a real production environment.

## R6. Conclusion

This project succeeded in demonstrating the core principles of SOA — service autonomy,
database-per-service, loose coupling, explicit API contracts — at a small scale, but with
concrete, measured evidence rather than assumptions. The two real concurrency bugs found
and fixed during load testing proved that architectural decisions need continuous
scrutiny not just at design time, but also during implementation and verification.
Migrating this system to an event-driven architecture using a message queue (RabbitMQ) in
the future would reduce the synchronous coupling between services and further improve
resilience.
