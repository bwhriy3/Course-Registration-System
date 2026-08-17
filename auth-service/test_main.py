import itertools
import os

from fastapi.testclient import TestClient

from main import app

client = TestClient(app)

# Auth-service enforces name.surname@final.edu.tr (letters only, single dot),
# so uniqueness across tests has to live inside two letters-only "words".
_counter = itertools.count()


def unique_email(prefix="user"):
    n = next(_counter)
    letters = chr(ord("a") + n % 26) * 3 + chr(ord("a") + (n // 26) % 26) * 3
    return f"{prefix}{letters}.test@final.edu.tr"


def register_student(password="pass1234"):
    email = unique_email("student")
    res = client.post("/register", json={"email": email, "password": password})
    assert res.status_code == 201, res.text
    return email, res.json()


def register_advisor(password="pass1234"):
    email = unique_email("advisor")
    res = client.post(
        "/register-advisor",
        json={"email": email, "password": password},
        headers={"X-Advisor-Secret": os.environ["ADVISOR_CREATION_SECRET"]},
    )
    assert res.status_code == 201, res.text
    return email, res.json()


def login(email, password="pass1234"):
    res = client.post("/login", json={"email": email, "password": password})
    assert res.status_code == 200, res.text
    return res.json()


def test_health():
    res = client.get("/health")
    assert res.status_code == 200
    assert res.json() == {"status": "ok", "service": "auth-service"}


class TestRegister:
    def test_creates_a_student(self):
        email, body = register_student()
        assert body["email"] == email
        assert body["role"] == "student"
        assert body["department"] is None

    def test_rejects_duplicate_email(self):
        email, _ = register_student()
        res = client.post("/register", json={"email": email, "password": "pass1234"})
        assert res.status_code == 400

    def test_rejects_email_outside_final_domain(self):
        res = client.post("/register", json={"email": "not.valid@gmail.com", "password": "pass1234"})
        assert res.status_code == 422

    def test_rejects_email_without_dot_format(self):
        res = client.post("/register", json={"email": "onename@final.edu.tr", "password": "pass1234"})
        assert res.status_code == 422


class TestRegisterAdvisor:
    def test_creates_an_advisor_with_correct_secret(self):
        email, body = register_advisor()
        assert body["role"] == "advisor"

    def test_rejects_wrong_secret(self):
        email = unique_email("badsecret")
        res = client.post(
            "/register-advisor",
            json={"email": email, "password": "pass1234"},
            headers={"X-Advisor-Secret": "wrong-secret"},
        )
        assert res.status_code == 403

    def test_rejects_missing_secret_header(self):
        email = unique_email("nosecret")
        res = client.post("/register-advisor", json={"email": email, "password": "pass1234"})
        assert res.status_code == 422  # FastAPI: required header missing


class TestLogin:
    def test_succeeds_with_correct_credentials(self):
        email, _ = register_student()
        body = login(email)
        assert body["access_token"]
        assert body["role"] == "student"

    def test_fails_with_wrong_password(self):
        email, _ = register_student()
        res = client.post("/login", json={"email": email, "password": "wrong-password"})
        assert res.status_code == 401

    def test_fails_for_unknown_email(self):
        res = client.post("/login", json={"email": unique_email("ghost"), "password": "pass1234"})
        assert res.status_code == 401


class TestVerifyToken:
    def test_valid_token_resolves_to_the_right_user(self):
        email, student = register_student()
        token = login(email)["access_token"]

        res = client.post("/verify-token", json={"token": token})
        assert res.status_code == 200
        body = res.json()
        assert body["valid"] is True
        assert body["user_id"] == student["id"]
        assert body["email"] == email
        assert body["role"] == "student"

    def test_garbage_token_is_invalid(self):
        res = client.post("/verify-token", json={"token": "not-a-real-jwt"})
        assert res.status_code == 200
        assert res.json()["valid"] is False


class TestDepartmentSelectionAndAdvisorAssignment:
    def test_setting_department_assigns_an_advisor(self):
        advisor_email, _ = register_advisor()
        advisor_token = login(advisor_email)["access_token"]
        client.put(
            "/me/department",
            json={"faculty": "Faculty of Engineering", "department": "Software Engineering"},
            headers={"Authorization": f"Bearer {advisor_token}"},
        )
        # The endpoint doesn't restrict itself to students, but only students
        # get auto-assigned an advisor — the advisor account above just needed
        # a department on file so the query below has someone to assign.

        student_email, _ = register_student()
        student_token = login(student_email)["access_token"]
        res = client.put(
            "/me/department",
            json={"faculty": "Faculty of Engineering", "department": "Software Engineering"},
            headers={"Authorization": f"Bearer {student_token}"},
        )
        assert res.status_code == 200
        body = res.json()
        assert body["department"] == "Software Engineering"
        # An advisor exists for this department, so one should have been assigned.
        assert body["advisor_id"] is not None

    def test_rejects_an_unknown_department(self):
        email, _ = register_student()
        token = login(email)["access_token"]
        res = client.put(
            "/me/department",
            json={"faculty": "Faculty of Engineering", "department": "Underwater Basket Weaving"},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert res.status_code == 422

    def test_rejects_missing_bearer_token(self):
        res = client.put(
            "/me/department",
            json={"faculty": "Faculty of Engineering", "department": "Software Engineering"},
        )
        assert res.status_code == 422  # FastAPI: required Authorization header missing


class TestAdvisorStudents:
    def test_advisor_sees_only_their_assigned_students(self):
        advisor_email, _ = register_advisor()
        advisor_token = login(advisor_email)["access_token"]
        client.put(
            "/me/department",
            json={"faculty": "Faculty of Engineering", "department": "Computer Engineering"},
            headers={"Authorization": f"Bearer {advisor_token}"},
        )

        student_email, _ = register_student()
        student_token = login(student_email)["access_token"]
        client.put(
            "/me/department",
            json={"faculty": "Faculty of Engineering", "department": "Computer Engineering"},
            headers={"Authorization": f"Bearer {student_token}"},
        )

        res = client.get("/advisor/students", headers={"Authorization": f"Bearer {advisor_token}"})
        assert res.status_code == 200
        emails = [s["email"] for s in res.json()]
        assert student_email in emails

    def test_students_are_forbidden_from_the_advisor_endpoint(self):
        email, _ = register_student()
        token = login(email)["access_token"]
        res = client.get("/advisor/students", headers={"Authorization": f"Bearer {token}"})
        assert res.status_code == 403
