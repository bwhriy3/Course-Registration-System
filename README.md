# University Course Registration System

An SOA-based university course registration system built from 4 independent microservices and a React frontend.

| Service | Language / Framework | Responsibility |
|---|---|---|
| `auth-service` | Python / FastAPI | User registration, login, JWT authentication |
| `course-service` | Node.js / Express | Course catalog (curriculum-based, 102 courses) |
| `registration-service` | Go | Course registration, advisor approve/reject flow |
| `notification-service` | Node.js / Express | Notification delivery |
| `frontend` | React / Vite | User interface |

## Requirements

- [Docker Desktop](https://www.docker.com/products/docker-desktop/) (installed and running)
- Git

Docker alone is enough — every service runs inside a container, so you don't need Python/Node/Go installed locally.

## Setup

1. Clone the repository:
   ```bash
   git clone https://github.com/bwhriy3/Course-Registration-System.git
   cd Course-Registration-System
   ```

2. Make sure Docker Desktop is running.

3. Build and start all services:
   ```bash
   docker compose up --build -d
   ```

4. Check that all services came up healthy:
   ```bash
   docker compose ps
   ```

## Access URLs

| Service | URL |
|---|---|
| Frontend | http://localhost:3010 |
| Auth Service | http://localhost:8011 |
| Course Service | http://localhost:8012 |
| Registration Service | http://localhost:8003 |
| Notification Service | http://localhost:8004 |

Open **http://localhost:3010** in your browser to use the application.

## Environment Variables

Each service ships a `.env.example` file. Default values are already defined in `docker-compose.yml` and work out of the box for development/demo purposes. For production, make sure to change `JWT_SECRET`, `ADVISOR_CREATION_SECRET`, `COURSE_SERVICE_INTERNAL_SECRET`, and `COURSE_SERVICE_ADMIN_SECRET`.

## Stopping the Services

```bash
docker compose down
```

To also wipe the databases:
```bash
docker compose down -v
```

## Tests

Each service has its own test suite:

- **auth-service**: `pytest`
- **course-service**, **notification-service**: `npm test` (Jest + Supertest)
- **registration-service**: `go test ./...`
- **frontend**: `npm test` (Vitest + React Testing Library)

## Documentation

The architecture document, sequence diagrams, measurement results, and Postman collection live in the `docs/` and `postman/` folders (delivered separately, not under version control).
