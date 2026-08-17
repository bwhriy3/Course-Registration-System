# Context & Container Diagrams

## System Context (C4 Level 1)

```mermaid
flowchart TB
    Student(["Student (User)"])
    System["University Course Registration System\n(SOA)"]

    Student -- "Registers / logs in / selects faculty-department / enrolls-unenrolls in courses" --> System
    System -- "JWT, department-specific course list, registration/unregistration confirmation" --> Student
```

## Container Diagram (C4 Level 2)

```mermaid
flowchart TB
    Student(["Student"])

    subgraph SOA["University Course Registration System"]
        Frontend["Frontend\n(React, :3000)"]
        Auth["Auth Service\n(FastAPI, :8001)"]
        Course["Course Service\n(Express, :8002)"]
        Registration["Registration Service\n(Go, :8003)"]
        Notification["Notification Service\n(Express, :8004)"]

        AuthDB[("auth.db\nSQLite\nusers: email, password_hash,\nfaculty, department, role, advisor_id")]
        CourseDB[("course.db\nSQLite\ncourses: name, department, capacity,\nyear (1-4 or null), is_elective")]
        RegDB[("registration.db\nSQLite\nregistrations: user_id, course_id (UNIQUE)\nregistration_locks: user_id, status\n(none/pending/approved/rejected)")]
    end

    Advisor(["Advisor"])

    Student --> Frontend
    Advisor --> Frontend
    Frontend -- "POST /register, /login\nPUT /me/department" --> Auth
    Frontend -- "GET /courses (all departments,\ngrouped by year/elective)" --> Course
    Frontend -- "POST /register-course, /unregister-course\nPOST /confirm-registration\nGET /registration-lock, /my-registrations" --> Registration
    Frontend -- "GET /registrations?user_id=\nPOST /advisor/approve-registration\nPOST /advisor/reject-registration\nPOST /advisor/reopen-registration" --> Registration

    Registration -- "POST /verify-token" --> Auth
    Registration -- "GET /courses/:id\nPOST /courses/:id/enroll\nPOST /courses/:id/unenroll\n(X-Internal-Secret)" --> Course
    Registration -- "POST /notify" --> Notification

    Auth --> AuthDB
    Course --> CourseDB
    Registration --> RegDB
```

Note: the course catalog's write endpoints (`POST/PUT/DELETE /courses`, protected by
`X-Admin-Secret`) are not part of the frontend/student flow — they are only used by the
seed/admin script, so they are omitted from the diagram.
