# Component & Deployment Diagrams

## Component Diagram — Registration Service (C4 Level 3)

```mermaid
flowchart TB
    subgraph Registration["Registration Service (Go)"]
        H1["HTTP Handler\n/register-course"]
        H2["HTTP Handler\n/unregister-course"]
        H3["HTTP Handler\n/my-registrations"]
        H4["HTTP Handler\n/confirm-registration"]
        H5["HTTP Handler\n/registration-lock"]
        H6["HTTP Handler\n/advisor/approve-registration\n/advisor/reject-registration\n/advisor/reopen-registration"]
        AuthClient["Auth Client\n(verify-token)"]
        CourseClient["Course Client\n(get / enroll / unenroll)"]
        NotifyClient["Notification Client\n(notify)"]
        Repo["Registration Repository\n(SQLite, UNIQUE user_id+course_id,\nmax 18 per student)"]
        LockRepo["Lock Repository\n(registration_locks:\nnone/pending/approved/rejected\nstate machine)"]
    end

    H1 --> AuthClient
    H1 --> CourseClient
    H1 --> Repo
    H1 --> LockRepo
    H1 --> NotifyClient
    H2 --> AuthClient
    H2 --> CourseClient
    H2 --> Repo
    H2 --> LockRepo
    H3 --> AuthClient
    H3 --> Repo
    H4 --> AuthClient
    H4 --> LockRepo
    H5 --> AuthClient
    H5 --> LockRepo
    H6 --> AuthClient
    H6 --> LockRepo
```

## Deployment Diagram

```mermaid
flowchart TB
    subgraph Host["Docker Host / docker-compose"]
        subgraph C1["auth-service container"]
            A["FastAPI + auth.db volume\n(users: faculty, department)"]
        end
        subgraph C2["course-service container"]
            B["Express + course.db volume\n(courses: faculty, department,\nseeded per curriculum)"]
        end
        subgraph C3["registration-service container"]
            C["Go binary + registration.db volume\n(register / unregister / my-registrations)"]
        end
        subgraph C4["notification-service container"]
            D["Express (in-memory)"]
        end
        subgraph C5["frontend container"]
            E["React (Vite dev server)\nTR/EN i18n"]
        end
    end

    Browser["Student Browser"] -- ":3000" --> E
    E -- ":8001" --> A
    E -- ":8002" --> B
    E -- ":8003" --> C
    C -- ":8001 (internal, CORS enabled)" --> A
    C -- ":8002 (internal, CORS enabled)" --> B
    C -- ":8004 (internal, CORS enabled)" --> D
```
