# Sequence Diagrams

## 1. Login + Faculty/Department Selection Flow

```mermaid
sequenceDiagram
    actor S as Student
    participant F as Frontend
    participant A as Auth Service

    S->>F: Enters email + password
    F->>A: POST /login
    A->>A: Verify password_hash (bcrypt)
    alt valid credentials
        A-->>F: 200 OK { access_token, faculty, department }
        alt department == null (first login)
            F-->>S: Show faculty/department selection screen
            S->>F: Selects faculty + department
            F->>A: PUT /me/department (Bearer JWT, { faculty, department })
            A-->>F: 200 OK { faculty, department }
            F-->>S: Redirect to course list (filtered by department)
        else department already set (returning login)
            F-->>S: Redirect straight to the course list
        end
    else invalid credentials
        A-->>F: 401 Unauthorized
        F-->>S: Show error message
    end
```

## 2. Registration Flow

```mermaid
sequenceDiagram
    actor S as Student
    participant F as Frontend
    participant R as Registration Service
    participant A as Auth Service
    participant C as Course Service
    participant N as Notification Service

    S->>F: Clicks "Enroll"
    F->>R: POST /register-course (Bearer JWT, course_id)
    R->>A: POST /verify-token
    A-->>R: { valid: true, user_id }
    R->>R: Check registrations table for user_id+course_id
    alt already registered
        R-->>F: 409 Conflict "already registered for this course"
    else 18-course limit reached
        R->>R: COUNT(user_id) >= 18
        R-->>F: 409 Conflict "maximum number of registered courses reached"
    else registration allowed
        R->>C: GET /courses/:id
        C-->>R: { capacity, enrolled_count }
        alt course is full
            R-->>F: 409 Conflict "course is full"
        else capacity available
            R->>C: POST /courses/:id/enroll
            C-->>R: 200 OK (enrolled_count +1)
            R->>R: INSERT into registrations (UNIQUE user_id+course_id)
            R->>N: POST /notify (best-effort)
            N-->>R: 201 Created
            R-->>F: 201 Created { registration }
            F-->>S: "Registration successful!" message
        end
    end
```

## 3. Unenroll Flow

```mermaid
sequenceDiagram
    actor S as Student
    participant F as Frontend
    participant R as Registration Service
    participant A as Auth Service
    participant C as Course Service

    S->>F: Clicks "Unenroll"
    F->>R: POST /unregister-course (Bearer JWT, course_id)
    R->>A: POST /verify-token
    A-->>R: { valid: true, user_id }
    R->>R: DELETE from registrations (user_id, course_id)
    alt registration not found
        R-->>F: 404 Not Found "not registered for this course"
    else deleted
        R->>C: POST /courses/:id/unenroll (enrolled_count -1, best-effort)
        C-->>R: 200 OK
        R-->>F: 200 OK "unregistered"
        F-->>S: "Unregistered" message, course list refreshes
    end
```

## 4. Course Selection Approval/Rejection Flow (Advisor)

```mermaid
sequenceDiagram
    actor S as Student
    actor D as Advisor
    participant F as Frontend
    participant R as Registration Service
    participant A as Auth Service

    S->>F: Clicks "Confirm My Course Selection"
    F->>R: POST /confirm-registration (Bearer JWT)
    R->>A: POST /verify-token
    A-->>R: { valid: true, user_id, role: "student" }
    R->>R: UPSERT registration_locks (status = pending)
    R-->>F: 200 OK { locked: true }
    F-->>S: "Awaiting Approval" badge, add/remove buttons are locked

    Note over D,F: The student appears as "pending" in the advisor's panel (sorted to the top)
    D->>F: Reviews the student's selected courses

    alt Advisor rejects
        D->>F: Clicks "Reject"
        F->>R: POST /advisor/reject-registration (Bearer JWT, user_id)
        R->>A: POST /verify-token (role check: advisor)
        A-->>R: { valid: true, role: "advisor" }
        R->>R: UPDATE registration_locks SET status='rejected' WHERE status='pending'
        R-->>F: 200 OK { status: "rejected" }
        F-->>D: "Rejected by Advisor" badge
        Note over S,R: The student's lock is released automatically — they can<br/>add/remove courses again and resubmit for approval (back to step 1)
    else Advisor approves
        D->>F: Clicks "Approve"
        F->>R: POST /advisor/approve-registration (Bearer JWT, user_id)
        R->>A: POST /verify-token (role check: advisor)
        A-->>R: { valid: true, role: "advisor" }
        R->>R: UPDATE registration_locks SET status='approved' WHERE status='pending'
        R-->>F: 200 OK { status: "approved" }
        F-->>S: "Approved by Advisor" badge — permanent lock
    end
```

## 5. Reopening a Selection for a New Term

```mermaid
sequenceDiagram
    actor D as Advisor
    participant F as Frontend
    participant R as Registration Service

    Note over D,R: Precondition: the student's status is "approved"
    D->>F: Clicks "Reopen for New Term"
    F->>R: POST /advisor/reopen-registration (Bearer JWT, user_id)
    R->>R: verify-token + role=advisor check
    R->>R: DELETE registration_locks WHERE user_id=? AND status='approved'
    alt selection is not approved
        R-->>F: 409 Conflict "no approved selection to reopen"
    else success
        R-->>F: 200 OK { status: "none" }
        Note over R: The student's registrations rows are NOT deleted —<br/>only the lock is removed, so the student can edit<br/>their current list and resubmit for approval
        F-->>D: Student is now in "has not submitted their course selection yet" status
    end
```

## 6. Notification Flow

```mermaid
sequenceDiagram
    participant R as Registration Service
    participant N as Notification Service

    R->>N: POST /notify { userId, courseId, type }
    N->>N: Log to console, append to in-memory list
    N-->>R: 201 Created { notification }
    Note over R,N: Even if the notification call fails,<br/>the registration itself is never rolled back (best-effort).
```
