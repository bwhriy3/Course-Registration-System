# ER Diagram

Each service owns its own database (database-per-service). There are no foreign keys
between them — `user_id` and `course_id` are used purely as application-level references.

```mermaid
erDiagram
    USERS {
        int id PK
        string email UK
        string password_hash
        string faculty
        string department
        string role "student | advisor"
        int advisor_id "ref: users.id (self, role=advisor)"
        datetime created_at
    }

    COURSES {
        int id PK
        string code "e.g. CSE101; used as a human-readable key for prerequisite_code"
        string name
        string name_tr "optional localized name; NULL falls back to name"
        string description
        string faculty
        string department "joined with ' / ' if mandatory in multiple departments"
        int year "1-4, NULL if elective"
        bool is_elective
        string prerequisite_code "FK-like ref to courses.code (app-level, not a DB FK); NULL if none"
        int capacity
        int enrolled_count
        datetime created_at
    }

    REGISTRATIONS {
        int id PK
        int user_id "ref: users.id (Auth Service)"
        int course_id "ref: courses.id (Course Service)"
        string status
        datetime created_at
    }

    REGISTRATION_LOCKS {
        int user_id PK "ref: users.id (Auth Service)"
        string status "none | pending | approved | rejected"
        datetime locked_at
        datetime decided_at "when the advisor approved/rejected; NULL if not yet decided"
    }

    USERS ||--o{ REGISTRATIONS : "enrolls in (cross-service)"
    COURSES ||--o{ REGISTRATIONS : "is enrolled in (cross-service)"
    USERS ||--o| REGISTRATION_LOCKS : "at most one active lock (cross-service)"
```

**Notes:**
- `USERS` → Auth Service (`auth.db`)
- `COURSES` → Course Service (`course.db`)
- `REGISTRATIONS`, `REGISTRATION_LOCKS` → Registration Service (`registration.db`)
- The `UNIQUE(user_id, course_id)` constraint on `REGISTRATIONS` ensures a student can
  register for the same course only once.
- A student's total registration count is capped at 18 by the Registration Service
  (application-level, not a database constraint).
- `REGISTRATION_LOCKS` keeps one row per student (`user_id` is the PK); the `status`
  state machine is: `none → pending` (student submits for approval) → `approved`
  (advisor approves, permanent) or `rejected` (advisor rejects → the student can edit
  again and return to `pending`). From `approved`, `POST /advisor/reopen-registration`
  can transition the state back to `none` (new-term scenario — `REGISTRATIONS` rows are
  not deleted during this transition).
