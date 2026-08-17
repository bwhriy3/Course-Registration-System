import logging
import os
import time

import secrets

from fastapi import FastAPI, Depends, Header, HTTPException, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.orm import Session
from sqlalchemy.exc import IntegrityError
from dotenv import load_dotenv

import models
import schemas
from database import engine, get_db
from auth_utils import hash_password, verify_password, create_access_token, decode_access_token

load_dotenv()

logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO"),
    format="%(asctime)s [auth-service] %(levelname)s %(message)s",
)
logger = logging.getLogger("auth-service")

models.Base.metadata.create_all(bind=engine)

ADVISOR_CAPACITY = 20
ADVISOR_CREATION_SECRET = os.getenv("ADVISOR_CREATION_SECRET", "change-me-advisor-secret")

with engine.connect() as conn:
    existing_columns = {row[1] for row in conn.execute(text("PRAGMA table_info(users)"))}
    for column in ("faculty", "department"):
        if column not in existing_columns:
            conn.execute(text(f"ALTER TABLE users ADD COLUMN {column} VARCHAR"))
    if "role" not in existing_columns:
        conn.execute(text("ALTER TABLE users ADD COLUMN role VARCHAR NOT NULL DEFAULT 'student'"))
    if "advisor_id" not in existing_columns:
        conn.execute(text("ALTER TABLE users ADD COLUMN advisor_id INTEGER"))
    conn.commit()

app = FastAPI(title="Auth Service", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def log_request_timing(request: Request, call_next):
    """Logs "METHOD path -> status Nms" for every request, so latency can be
    grepped/aggregated for measurement (see docs/measurements.md)."""
    start = time.perf_counter()
    response = await call_next(request)
    elapsed_ms = (time.perf_counter() - start) * 1000
    logger.info("%s %s -> %d %.1fms", request.method, request.url.path, response.status_code, elapsed_ms)
    return response


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    first_error = exc.errors()[0]
    message = first_error.get("msg", "Invalid request")
    message = message.removeprefix("Value error, ")
    return JSONResponse(status_code=422, content={"detail": message})


@app.exception_handler(Exception)
async def unhandled_exception_handler(request, exc):
    logger.exception("Unhandled error: %s", exc)
    return JSONResponse(status_code=500, content={"detail": "Internal server error"})


@app.get("/health")
def health():
    return {"status": "ok", "service": "auth-service"}


@app.post("/register", response_model=schemas.UserOut, status_code=status.HTTP_201_CREATED)
def register(user_in: schemas.UserCreate, db: Session = Depends(get_db)):
    user = models.User(
        email=user_in.email,
        password_hash=hash_password(user_in.password),
        role="student",
    )
    db.add(user)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        logger.warning("Registration failed, email already exists: %s", user_in.email)
        raise HTTPException(status_code=400, detail="Email already registered")
    db.refresh(user)
    logger.info("User registered: id=%s email=%s", user.id, user.email)
    return user


@app.post("/register-advisor", response_model=schemas.UserOut, status_code=status.HTTP_201_CREATED)
def register_advisor(
    user_in: schemas.AdvisorCreate,
    db: Session = Depends(get_db),
    x_advisor_secret: str = Header(...),
):
    if not secrets.compare_digest(x_advisor_secret, ADVISOR_CREATION_SECRET):
        logger.warning("Advisor creation rejected: invalid secret for email=%s", user_in.email)
        raise HTTPException(status_code=403, detail="Invalid advisor creation secret")
    user = models.User(
        email=user_in.email,
        password_hash=hash_password(user_in.password),
        role="advisor",
    )
    db.add(user)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        logger.warning("Advisor registration failed, email already exists: %s", user_in.email)
        raise HTTPException(status_code=400, detail="Email already registered")
    db.refresh(user)
    logger.info("Advisor registered: id=%s email=%s", user.id, user.email)
    return user


@app.post("/login", response_model=schemas.Token)
def login(credentials: schemas.UserLogin, db: Session = Depends(get_db)):
    user = db.query(models.User).filter(models.User.email == credentials.email).first()
    if not user or not verify_password(credentials.password, user.password_hash):
        logger.warning("Login failed for email=%s", credentials.email)
        raise HTTPException(status_code=401, detail="Invalid email or password")
    token = create_access_token(user_id=user.id, email=user.email, role=user.role)
    logger.info("User logged in: id=%s email=%s role=%s", user.id, user.email, user.role)
    return schemas.Token(
        access_token=token, role=user.role, faculty=user.faculty, department=user.department
    )


def get_current_user(
    authorization: str = Header(...),
    db: Session = Depends(get_db),
) -> models.User:
    if not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Missing bearer token")
    token = authorization.split(" ", 1)[1]
    payload = decode_access_token(token)
    if payload is None:
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    user = db.query(models.User).filter(models.User.id == int(payload.get("sub"))).first()
    if user is None:
        raise HTTPException(status_code=401, detail="User not found")
    return user


def assign_least_loaded_advisor(db: Session, department: str) -> int | None:
    advisors = db.query(models.User).filter(
        models.User.role == "advisor",
        models.User.department == department,
    ).all()
    if not advisors:
        return None

    def load(advisor: models.User) -> int:
        return db.query(models.User).filter(models.User.advisor_id == advisor.id).count()

    candidates = [(a, load(a)) for a in advisors]
    candidates = [c for c in candidates if c[1] < ADVISOR_CAPACITY] or candidates
    candidates.sort(key=lambda c: c[1])
    return candidates[0][0].id


@app.put("/me/department", response_model=schemas.UserOut)
def set_department(
    selection: schemas.DepartmentSelection,
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    current_user.faculty = selection.faculty
    current_user.department = selection.department
    if current_user.role == "student" and current_user.advisor_id is None:
        current_user.advisor_id = assign_least_loaded_advisor(db, selection.department)
    db.commit()
    db.refresh(current_user)
    logger.info(
        "User %s selected faculty=%s department=%s advisor_id=%s",
        current_user.id, current_user.faculty, current_user.department, current_user.advisor_id,
    )
    return current_user


@app.get("/me/advisor", response_model=schemas.AdvisorInfo)
def get_my_advisor(
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if current_user.role != "student" or current_user.advisor_id is None:
        return schemas.AdvisorInfo(email=None)
    advisor = db.query(models.User).filter(models.User.id == current_user.advisor_id).first()
    return schemas.AdvisorInfo(email=advisor.email if advisor else None)


@app.get("/advisor/students", response_model=list[schemas.AdvisorStudent])
def list_advisor_students(
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if current_user.role != "advisor":
        raise HTTPException(status_code=403, detail="Only advisors can access this endpoint")
    students = db.query(models.User).filter(models.User.advisor_id == current_user.id).all()
    return students


@app.post("/verify-token", response_model=schemas.TokenVerifyResponse)
def verify_token(req: schemas.TokenVerifyRequest):
    payload = decode_access_token(req.token)
    if payload is None:
        return schemas.TokenVerifyResponse(valid=False)
    return schemas.TokenVerifyResponse(
        valid=True,
        user_id=int(payload.get("sub")),
        email=payload.get("email"),
        role=payload.get("role", "student"),
    )
