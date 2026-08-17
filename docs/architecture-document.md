# Software Architecture Documentation — University Course Registration System

**Course:** SFWE415 – Software Architecture
**Architectural Style:** Service-Oriented Architecture (SOA)

---

## 1. Problem Statement

Universities typically run course registration as a single monolithic application, which
makes it hard to isolate failures, scale individual workflows, or evolve one part of the
system (e.g. notifications) without touching everything else. This project designs and
implements a course registration system built from independent services with clearly
separated responsibilities, instead of a single monolith. The system distributes user
authentication, course catalog management, registration handling, and notification
generation across separate services in order to demonstrate core SOA principles: service
autonomy, loose coupling, and explicit contracts between services.

## 2. Objectives

- At least 4 independent services, each implemented with a different technology stack
  (technology heterogeneity).
- REST-based, well-defined contracts for inter-service communication.
- JWT-based authentication/authorization.
- Database-per-service: each service owns and exclusively accesses its own data store.
- Independent deployability and horizontal scaling potential via Docker.
- A registration workflow that demonstrably orchestrates multiple services through
  synchronous REST calls.

## 3. Requirements

### 3.1 Functional Requirements

| # | Requirement |
|---|---|
| FR1 | A student must be able to register and log in using an email in the `name.surname@final.edu.tr` format |
| FR2 | On first login, a student selects a faculty/department; this selection is remembered on subsequent logins |
| FR3 | The system must display the student's course list, grouped by year and by mandatory/elective, filtered to their department |
| FR4 | A student must be able to enroll in and unenroll from a course (enrollment must be rejected once capacity is reached) |
| FR5 | A student cannot enroll in the same course twice, and may enroll in at most 18 courses per term |
| FR6 | A student must be able to submit their course selection for advisor approval (a locking mechanism) |
| FR7 | An advisor must be able to view, approve, or reject the course selections of the students assigned to them |
| FR8 | An advisor must be able to reopen an already-approved selection for a new term |
| FR9 | A notification must be generated whenever a registration succeeds |
| FR10 | The course catalog must be creatable, updatable, and deletable under admin authorization |

### 3.2 Non-Functional Requirements (mapped to Quality Attributes)

| # | Requirement | Related Quality Attribute |
|---|---|---|
| NFR1 | The system must complete critical flows (registration) even if a downstream service (e.g. Notification Service) is unavailable | Availability, Fault Tolerance |
| NFR2 | User credentials (passwords) must never be stored in plaintext | Security |
| NFR3 | Inter-service authentication secrets must only be known to the services that need them | Security |
| NFR4 | Concurrent registration requests must never allow enrollment to exceed course capacity (race-condition safe) | Reliability |
| NFR5 | p95 latency should stay under ~25ms for course listing and ~150ms for registration (at 45 concurrent users) | Performance |
| NFR6 | Each service must be independently restartable/deployable without requiring changes to other services | Maintainability, Modifiability |
| NFR7 | The architecture must allow horizontal scaling (multiple instances of the same service) | Scalability |

## 4. Architectural Style

The system follows a **Service-Oriented Architecture (SOA)** built from four independently
deployable services communicating over synchronous REST:

- **Auth Service** — identity, authentication, faculty/department assignment, advisor
  assignment.
- **Course Service** — course catalog, capacity/enrollment counters.
- **Registration Service** — orchestrates the registration workflow across the other
  services; owns the approval/rejection state machine.
- **Notification Service** — generates registration notifications, decoupled from the
  critical path (best-effort).

Each service owns its own database (SQLite) and is never accessed directly by another
service's data layer — all cross-service interaction happens through REST contracts. This
is discussed further, together with the SOA-vs-microservices terminology question, in
§9.

## 5. Technology Selection

| Service | Language / Framework | Database | Rationale |
|---|---|---|---|
| Auth Service | Python, FastAPI | SQLite | Fast to build a clean REST + JWT + password-hashing service with strong typing via Pydantic |
| Course Service | Node.js, Express, better-sqlite3 | SQLite | Simple CRUD + filtering service; synchronous SQLite driver keeps the enrollment counter update atomic |
| Registration Service | Go, standard library `net/http` | SQLite | Deliberately chosen for technology diversity (see Decision #6) and for its strong concurrency primitives, relevant to the orchestration/locking workload |
| Notification Service | Node.js, Express | in-memory | Lightweight, non-critical, best-effort receiver — no persistence requirement |
| Frontend | React (Vite) | — | Component-based SPA, fast dev server, small bundle |
| Infrastructure | Docker Compose | — | Independent containers per service, reproducible local orchestration |

Using three different backend ecosystems (Python, Node.js, Go) directly satisfies the
technology-heterogeneity objective (§2) and forces the team to design contracts that are
technology-agnostic (plain REST/JSON), rather than relying on a shared language-specific
framework or ORM across services.

## 6. Architectural Decisions

| # | Decision | Rationale |
|---|---|---|
| 1 | SOA with synchronous REST was chosen over an Event-Driven Architecture (EDA) | Simplicity at student-project scope; the inter-service flow stays easy to trace end-to-end (see §10 for how this could evolve into an EDA with RabbitMQ) |
| 2 | Database-per-service (a separate SQLite database per service) | Service autonomy and loose coupling; one service's schema changes can never break another service |
| 3 | JWT verification is centralized in the Auth Service; other services call `/verify-token` | Auth Service is the single source of truth for identity; the Registration Service never needs to know the JWT secret, reducing the blast radius of a secret leak |
| 4 | Capacity checking and increment happen inside the Course Service (`/courses/:id/enroll`) | The Registration Service never touches Course Service's data directly; the race condition is contained to a single SQL `UPDATE` inside Course Service |
| 5 | The notification call is best-effort — a failure never rolls back the registration | Notifications are not on the critical path of registration; availability is prioritized over the notification side-effect |
| 6 | The Registration Service was written in Go | Satisfies the technology-heterogeneity objective (Python + Node.js + Go = three distinct ecosystems) |
| 7 | Every service is configured through its own `.env` file | Standard configuration management, portability across environments |
| 8 | Faculty/department is stored on the user profile (Auth Service) and also tagged on courses (Course Service) | A student selects their department once and it is remembered on later logins; the course list is filtered server-side via `GET /courses?department=` |
| 9 | A student can register for the same course only once (`UNIQUE(user_id, course_id)` plus an application-level check) | Data consistency enforced with defence in depth — both a DB constraint and an explicit check in the Registration Service |
| 10 | A hard cap of 18 registered courses per student (enforced at the application level) | Simulates a realistic academic term quota |
| 11 | Unregistering (`POST /unregister-course`) is a separate orchestration flow | Registration and unregistration are symmetric but distinct responsibilities; decrementing capacity is best-effort (the registration row is still deleted even if Course Service is unreachable) |
| 12 | A manual CORS middleware was added to the Registration Service (the other services use a ready-made library) | Go's standard library has no built-in CORS handling; required so the frontend (Vite dev server, a different origin) can call it |
| 13 | `role` (`student`/`advisor`) is embedded as a JWT claim and also stored on the user record in Auth Service | Lets the Registration Service perform role-based authorization statelessly, without re-querying Auth Service on every request |
| 14 | The Registration Service authorizes by JWT role: `/register-course` and `/unregister-course` are student-only, `/registrations?user_id=` is advisor-only | Prevents an advisor from registering courses under their own name, and prevents a student from viewing another student's course list |
| 15 | An advisor account cannot be created through the public `/register` endpoint; a separate `POST /register-advisor` endpoint requires a shared secret (`ADVISOR_CREATION_SECRET`) | Closes off a privilege-escalation path — no one who merely knows the API can grant themselves the advisor role |
| 16 | When a student is assigned to a department for the first time, they are auto-assigned to the least-loaded advisor in that department (target: 20 students/advisor, not a hard limit) | Advisor assignment scales without a manual admin step; students are never left without an advisor once capacity is reached |
| 17 | Course selection is managed through an approval workflow (`registration_locks.status`: `none → pending → approved`/`rejected`); an advisor has no direct authority to add/remove courses on a student's behalf outside that workflow | Models the real university process more faithfully (the student makes the selection, the advisor approves or rejects it) rather than letting the advisor edit the selection directly |
| 18 | Course Service's write endpoints (`POST/PUT/DELETE /courses`) are protected by a shared `X-Admin-Secret` | There is no separate admin role/UI in the system; catalog management is a one-off seeding task, so a shared internal secret was judged sufficient rather than building a full admin-auth flow |
| 19 | The Registration Service's SQLite connection uses `journal_mode=WAL`, `busy_timeout=5000`, and `SetMaxOpenConns(1)` | A k6 load test measured a 25.67% error rate (`SQLITE_BUSY`) under concurrent writes (see [`docs/measurements.md §2`](measurements.md)); since `busy_timeout` is a per-connection setting, pinning the pool to a single connection was required — SQLite is single-writer anyway, so this costs nothing in correctness |
| 20 | A UNIQUE-constraint violation in `registerCourse` now returns `409 "already registered"` instead of `500` | A second bug found by the same load test: a check-then-act (TOCTOU) race where two concurrent requests could both pass the `RegistrationExists` check; the losing `INSERT` is now translated to the correct HTTP status, with a `-race`-verified regression test added |

## 7. Service Contracts (Summary)

**Auth Service** (`:8001`)
- `POST /register` — { email, password } → 201 { id, email, role: "student", faculty, department } (email must match `name.surname@final.edu.tr`; role is always student)
- `POST /register-advisor` — Header: `X-Advisor-Secret: <ADVISOR_CREATION_SECRET>`, Body: { email, password } → 201 { id, email, role: "advisor", ... }
- `POST /login` — { email, password } → 200 { access_token, token_type, role, faculty, department }
- `POST /verify-token` — { token } → 200 { valid, user_id, email, role }
- `PUT /me/department` — Header: `Authorization: Bearer <JWT>`, Body: { faculty, department } → 200 { id, email, faculty, department } (if the user is a student without an advisor yet, auto-assignment is triggered)
- `GET /me/advisor` — Header: `Authorization: Bearer <JWT>`, student-only → 200 { email } (the assigned advisor's contact email)
- `GET /advisor/students` — Header: `Authorization: Bearer <JWT>`, advisor-only → 200 [ { id, email, faculty, department } ]

**Course Service** (`:8002`)
- `GET /courses` — optional `?department=` filter, public
- `GET /courses/:id` — public
- `POST /courses`, `PUT /courses/:id`, `DELETE /courses/:id` — **admin-only**, requires
  Header: `X-Admin-Secret: <COURSE_SERVICE_ADMIN_SECRET>`
- `POST /courses/:id/enroll` — internal (`X-Internal-Secret`), increments `enrolled_count` with a capacity check
- `POST /courses/:id/unenroll` — internal (`X-Internal-Secret`), decrements `enrolled_count` (never below zero)

**Registration Service** (`:8003`)
- `POST /register-course` — Header: `Authorization: Bearer <JWT>` (student-only), Body: { course_id }
  → orchestrates: verify-token → role check → lock check → duplicate-registration check → 18-course limit check → get course → enroll → INSERT registration → notify
- `POST /unregister-course` — Header: `Authorization: Bearer <JWT>` (student-only), Body: { course_id }
  → orchestrates: verify-token → role check → lock check → DELETE registration → unenroll (best-effort)
- `POST /confirm-registration` — Header: `Authorization: Bearer <JWT>` (student-only)
  → locks the current selection, sets `registration_locks.status = pending`
- `GET /registration-lock` — Header: `Authorization: Bearer <JWT>`; a student sees their own status,
  an advisor can pass `?user_id=` to check another student's status → `{ locked, status }`
- `GET /my-registrations` — Header: `Authorization: Bearer <JWT>` → 200 [ { id, user_id, course_id, status, created_at } ]
- `GET /registrations?user_id=` — Header: `Authorization: Bearer <JWT>` (advisor-only) → 200 [ { id, user_id, course_id, status, created_at } ]
- `POST /advisor/approve-registration` — Body: { user_id }, advisor-only,
  only applies to a selection in `pending` status (otherwise `409`) → `status: approved`
- `POST /advisor/reject-registration` — Body: { user_id }, advisor-only,
  only applies to a selection in `pending` status (otherwise `409`) → `status: rejected`
  (the student's lock is released; `registrations` rows are not deleted)
- `POST /advisor/reopen-registration` — Body: { user_id }, advisor-only,
  only applies to a selection in `approved` status (otherwise `409`) → `status: none`
  (new-term scenario; the student's existing course list is kept, only the lock is removed)

**Notification Service** (`:8004`)
- `POST /notify` — { userId, courseId, type, message } → 201 { notification }
- `GET /notifications` — for demo/inspection purposes

## 8. Quality Attributes

| Attribute | How it is achieved | Measured? |
|---|---|---|
| **Scalability** | Services are stateless (aside from each one's own SQLite file); each runs as an independent Docker Compose container and can scale horizontally | k6 load test: 45 concurrent VUs, p95 browse=20.7ms, p95 register=118.7ms — see [`docs/measurements.md §2`](measurements.md) |
| **Security** | JWT-based auth, bcrypt password hashing, the JWT secret is held only by Auth Service, role-based authorization (`student`/`advisor`), course-catalog write endpoints are admin-secret protected (see §11) | Partial: role/secret checks are covered by tests (92 unit tests); no penetration test/scan performed |
| **Performance** | Lightweight services (SQLite, minimal dependencies), synchronous calls bounded by a 5-second timeout | Yes — request-level timing logs plus k6 latency measurements, see [`docs/measurements.md §1-2`](measurements.md) |
| **Availability** | Services run independently; registration still completes if the Notification Service is down (best-effort notify) | Yes — a real "kill the service" experiment: registration still returned 201 while notification-service was DOWN, see [`docs/measurements.md §4`](measurements.md) |
| **Maintainability** | Clear REST contracts, separate codebases, each service has its own Dockerfile/`.env` | Indirect: test coverage figures (56.9%–97%) serve as a maintainability signal, see [`docs/measurements.md §3`](measurements.md) |
| **Modifiability** | Loose coupling: no service reaches into another service's database, all communication goes through REST contracts; a service's internal schema (e.g. adding a column to `courses`) never affects another service; a new service (e.g. a future "Transcript Service") could be added without touching the existing ones | Indirect: none of the 20 architectural decisions (§6) couple two services' schemas together; new `role`/`department` fields were added to Auth Service without requiring changes elsewhere |
| **Reliability** | Non-critical calls (notification) are best-effort; data consistency at critical points is enforced with DB constraints (UNIQUE, state machine); concurrent-write bugs (SQLITE_BUSY, TOCTOU) were found and fixed | Yes — after the fix, the concurrent-registration error rate in the k6 load test dropped from 25.67% to 0%, see [`docs/measurements.md §2`](measurements.md); regression tests verified with the `-race` flag |
| **Fault Tolerance** | If the Registration Service cannot reach Auth/Course Service it returns 503 Service Unavailable; a full course returns 409 Conflict | Yes — an auth-service-DOWN experiment returned 503 after 5184ms (consistent with the configured 5s timeout), see [`docs/measurements.md §4`](measurements.md). The load test also surfaced and fixed two real concurrency bugs (SQLITE_BUSY, TOCTOU race) |

## 9. Design Trade-offs

- **Synchronous REST vs. Event-Driven Architecture:** Synchronous REST is simpler and
  easier to trace, but it makes the Registration Service's availability depend on the
  availability of the Auth and Course services (cascading-failure risk). An EDA
  (RabbitMQ) would remove that dependency at the cost of added complexity — simplicity
  was chosen for this project's scope.
- **SQLite vs. a centralized database:** SQLite makes the database-per-service principle
  easy to demonstrate, but it is limited for production-scale horizontal write
  concurrency. This is no longer a speculative concern — it was measured directly in the
  k6 load test (see Decision #19, [`docs/measurements.md §2`](measurements.md)): a
  25.67% error rate under concurrent writes before the fix, dropping to 0% after adding
  `WAL` mode, `busy_timeout`, and pinning the connection pool to one connection.
- **Calling `/verify-token` instead of sharing the JWT secret:** This adds one extra
  network call per authenticated request, but it removes the risk of secret leakage and
  the tight coupling that sharing a signing secret across services would introduce.

## 10. Extension Idea (Event-Driven Architecture)

The Notification Service could be replaced with a RabbitMQ-based flow: the Registration
Service publishes a `course.registered` event on a successful registration, and the
Notification Service subscribes to that event. This removes the synchronous dependency
between the two services and also matches the course's alternative EDA option.

## 11. Security Notes — Secrets Management

The system defines four shared secrets, all configured in `docker-compose.yml` via
`${VAR:-change-me-*}` defaults:

| Secret | Used for | Who should know it |
|---|---|---|
| `JWT_SECRET` | Signing/verifying JWTs in Auth Service | Auth Service only |
| `ADVISOR_CREATION_SECRET` | Header for `POST /register-advisor` | only whoever is authorized to create advisor accounts (a script/admin) |
| `COURSE_SERVICE_INTERNAL_SECRET` | Registration Service → Course Service enroll/unenroll calls | Registration Service + Course Service |
| `COURSE_SERVICE_ADMIN_SECRET` | Course catalog CRUD (`POST/PUT/DELETE /courses`) | only whoever manages the course catalog |

**Deliberate scope limitations:**
- The default `change-me-*` values are for development/demo only; a real deployment
  would need to override them via environment variables and never commit real values to
  the repository (this is why the `.env.example` files only hold placeholders).
- Course Service has no separate admin *role* (per-user authorization) — it is protected
  by a shared secret instead. This is a conscious scoping decision: catalog management is
  not part of the student/advisor workflow, it is a one-off curriculum/seed operation; a
  full admin-auth flow (roles, sessions, audit trail) would add unnecessary complexity at
  this project's scale.
- CORS is `*` on every service — for development convenience; a production deployment
  should restrict it to a specific origin.

## 12. SOA or Microservices? A Note on Positioning

This project is labeled a "Service-Oriented Architecture" (see §4, Decision #1), but it
does not include some elements of a classic enterprise SOA (an Enterprise Service Bus, a
centralized service registry/discovery mechanism, WS-* contract standards) — instead,
services find and call each other directly over REST, using the DNS that Docker Compose
provides. This is closer to what the literature usually calls a "microservices
architecture."

This is a deliberate terminology choice: the course asked for an SOA/EDA architectural
choice, and this project demonstrates the core principles of SOA — synchronous REST,
non-shared databases, independent deployability — so the "SOA" label was used, even
though "microservices" would be an equally valid classification. Being able to draw this
distinction clearly in a defense (no ESB, no service registry, each service owns its
data, point-to-point REST communication) is important — it should be presented as a
conscious classification decision, not an inconsistency between what was said and what
was built.

## 13. Known Limitations / Future Work

- **Prerequisite check is registration-based, not completion-based.** A course with a
  `prerequisite_code` currently blocks enrollment unless the student has *ever registered*
  for the prerequisite course (`RegistrationExists`); it does not check whether the
  student passed it, or track academic terms/class standing at all. The system has no
  concept of grades, terms, or completed vs. in-progress coursework. Modeling "a student
  becomes eligible once they reach a given class year and have passed the prerequisite"
  would require a new academic-history domain (grades, terms, GPA/class standing),
  effectively a new service or a substantial extension of an existing one. This was judged
  out of scope for the current project — the architecture's focus is on service
  boundaries, orchestration, and inter-service contracts, not on modeling the full
  academic business process — and is left as a documented future extension rather than
  implemented now.

