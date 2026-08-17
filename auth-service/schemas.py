import re

from pydantic import BaseModel, EmailStr, field_validator

FINAL_EMAIL_PATTERN = re.compile(r"^[a-zA-Z]+\.[a-zA-Z]+@final\.edu\.tr$")


def validate_final_email(email: str) -> str:
    if not FINAL_EMAIL_PATTERN.match(email):
        raise ValueError("Email must match the pattern name.surname@final.edu.tr")
    return email


class UserCreate(BaseModel):
    """Public self-registration — always creates a student. Role cannot be set here."""

    email: EmailStr
    password: str

    @field_validator("email")
    @classmethod
    def check_email_domain(cls, v: str) -> str:
        return validate_final_email(v)


class AdvisorCreate(BaseModel):
    """Advisor account creation — requires ADVISOR_CREATION_SECRET, not exposed publicly."""

    email: EmailStr
    password: str

    @field_validator("email")
    @classmethod
    def check_email_domain(cls, v: str) -> str:
        return validate_final_email(v)


class UserLogin(BaseModel):
    email: EmailStr
    password: str

    @field_validator("email")
    @classmethod
    def check_email_domain(cls, v: str) -> str:
        return validate_final_email(v)


class Token(BaseModel):
    access_token: str
    token_type: str = "bearer"
    role: str = "student"
    faculty: str | None = None
    department: str | None = None


class UserOut(BaseModel):
    id: int
    email: EmailStr
    role: str = "student"
    faculty: str | None = None
    department: str | None = None
    advisor_id: int | None = None

    class Config:
        from_attributes = True


class AdvisorStudent(BaseModel):
    id: int
    email: EmailStr
    faculty: str | None = None
    department: str | None = None

    class Config:
        from_attributes = True


class AdvisorInfo(BaseModel):
    email: EmailStr | None = None


class TokenVerifyRequest(BaseModel):
    token: str


class TokenVerifyResponse(BaseModel):
    valid: bool
    user_id: int | None = None
    email: str | None = None
    role: str | None = None


ALLOWED_DEPARTMENTS = {
    "Software Engineering",
    "Computer Engineering",
    "Artificial Intelligence Engineering",
}


class DepartmentSelection(BaseModel):
    faculty: str
    department: str

    @field_validator("department")
    @classmethod
    def check_department(cls, v: str) -> str:
        if v not in ALLOWED_DEPARTMENTS:
            raise ValueError(f"Department must be one of {sorted(ALLOWED_DEPARTMENTS)}")
        return v
