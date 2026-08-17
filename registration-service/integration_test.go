//go:build integration

// Integration tests exercise the REAL running stack (auth-service, course-service,
// registration-service, notification-service) over HTTP, unlike handlers_test.go
// which mocks the downstream services. They require `docker compose up -d` to
// already be running with services reachable on their published localhost ports,
// and are excluded from the default `go test ./...` run via the "integration"
// build tag so CI/local unit runs stay fast and offline.
//
// Run with:
//
//	docker compose up --build -d
//	go test -tags=integration ./... -run TestIntegration -v
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math/rand"
	"net/http"
	"testing"
	"time"
)

// randomLetters returns n random lowercase letters, used to build unique but
// pattern-valid test emails (auth-service only accepts name.surname@final.edu.tr,
// letters only — no digits, no underscores).
func randomLetters(n int) string {
	const alphabet = "abcdefghijklmnopqrstuvwxyz"
	b := make([]byte, n)
	for i := range b {
		b[i] = alphabet[rand.Intn(len(alphabet))]
	}
	return string(b)
}

const (
	integrationAuthURL         = "http://localhost:8011"
	integrationCourseURL       = "http://localhost:8012"
	integrationRegistrationURL = "http://localhost:8003"
	// Matches auth-service's default (auth-service/.env.example); override via
	// the same env var docker-compose reads if your local stack changed it.
	integrationAdvisorSecret = "change-me-advisor-secret"
)

// httpJSONWithHeader is httpJSON plus one extra header, used for the
// advisor-account-creation endpoint's X-Advisor-Secret requirement.
func httpJSONWithHeader(t *testing.T, method, url, token, headerName, headerValue string, body interface{}) (int, map[string]interface{}) {
	t.Helper()
	var reader *bytes.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal request body: %v", err)
		}
		reader = bytes.NewReader(b)
	} else {
		reader = bytes.NewReader(nil)
	}
	req, err := http.NewRequest(method, url, reader)
	if err != nil {
		t.Fatalf("build request: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if headerName != "" {
		req.Header.Set(headerName, headerValue)
	}
	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("%s %s: request failed (is `docker compose up -d` running?): %v", method, url, err)
	}
	defer resp.Body.Close()

	var parsed map[string]interface{}
	json.NewDecoder(resp.Body).Decode(&parsed)
	return resp.StatusCode, parsed
}

func httpJSON(t *testing.T, method, url, token string, body interface{}) (int, map[string]interface{}) {
	t.Helper()
	var reader *bytes.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal request body: %v", err)
		}
		reader = bytes.NewReader(b)
	} else {
		reader = bytes.NewReader(nil)
	}
	req, err := http.NewRequest(method, url, reader)
	if err != nil {
		t.Fatalf("build request: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("%s %s: request failed (is `docker compose up -d` running?): %v", method, url, err)
	}
	defer resp.Body.Close()

	var parsed map[string]interface{}
	json.NewDecoder(resp.Body).Decode(&parsed) // best-effort; some endpoints return arrays/204
	return resp.StatusCode, parsed
}

// registerTestUser creates a fresh student or advisor account (so the test
// doesn't depend on any pre-seeded fixture data), logs in, and returns its
// access token and numeric user id. Student accounts go through the public
// /register endpoint; advisor accounts require the internal /register-advisor
// endpoint plus X-Advisor-Secret, mirroring how the real seeding scripts do it.
func registerTestUser(t *testing.T, role string) (token string, userID int64) {
	t.Helper()
	// auth-service enforces name.surname@final.edu.tr (letters only, single dot),
	// so the uniqueness has to live inside two letters-only "words".
	email := fmt.Sprintf("itest%s.%s@final.edu.tr", randomLetters(6), role)

	if role == "advisor" {
		status, body := httpJSONWithHeader(t, http.MethodPost, integrationAuthURL+"/register-advisor", "",
			"X-Advisor-Secret", integrationAdvisorSecret,
			map[string]string{"email": email, "password": "pass1234"})
		if status != http.StatusCreated {
			t.Fatalf("expected register-advisor to return 201, got %d: %v", status, body)
		}
	} else {
		status, body := httpJSON(t, http.MethodPost, integrationAuthURL+"/register", "", map[string]string{
			"email":    email,
			"password": "pass1234",
		})
		if status != http.StatusCreated {
			t.Fatalf("expected register to return 201, got %d: %v", status, body)
		}
	}

	status, body := httpJSON(t, http.MethodPost, integrationAuthURL+"/login", "", map[string]string{
		"email":    email,
		"password": "pass1234",
	})
	if status != http.StatusOK {
		t.Fatalf("expected login to succeed, got status %d: %v", status, body)
	}
	tok, ok := body["access_token"].(string)
	if !ok || tok == "" {
		t.Fatalf("login response missing access_token: %v", body)
	}

	// There's no /me endpoint; verify-token is the same call registration-service
	// itself makes to resolve a JWT to a numeric user id.
	status, verifyBody := httpJSON(t, http.MethodPost, integrationAuthURL+"/verify-token", "", map[string]string{
		"token": tok,
	})
	if status != http.StatusOK || verifyBody["valid"] != true {
		t.Fatalf("expected verify-token to confirm the fresh token, got %d: %v", status, verifyBody)
	}
	idFloat, ok := verifyBody["user_id"].(float64)
	if !ok {
		t.Fatalf("verify-token response missing numeric user_id: %v", verifyBody)
	}
	return tok, int64(idFloat)
}

// fetchCourses reads the real, currently-seeded course list from course-service.
// GET /courses returns a JSON array, unlike every other endpoint here which
// returns an object, hence the separate decode path from httpJSON.
func fetchCourses(t *testing.T) []map[string]interface{} {
	t.Helper()
	req, err := http.NewRequest(http.MethodGet, integrationCourseURL+"/courses", nil)
	if err != nil {
		t.Fatalf("build request: %v", err)
	}
	resp, err := (&http.Client{Timeout: 10 * time.Second}).Do(req)
	if err != nil {
		t.Fatalf("GET /courses failed (is `docker compose up -d` running?): %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected course list to load with 200, got %d", resp.StatusCode)
	}
	var courses []map[string]interface{}
	if err := json.NewDecoder(resp.Body).Decode(&courses); err != nil {
		t.Fatalf("decode course list: %v", err)
	}
	return courses
}

// TestIntegrationFullRegistrationFlow drives the whole confirm -> pending ->
// advisor decision loop across the real services, matching what the frontend
// actually does: register-course, confirm-registration, then an advisor
// approves or rejects it and the student sees the resulting status.
func TestIntegrationFullRegistrationFlow(t *testing.T) {
	studentToken, studentID := registerTestUser(t, "student")
	advisorToken, _ := registerTestUser(t, "advisor")

	courses := fetchCourses(t)
	if len(courses) == 0 {
		t.Fatalf("expected at least one seeded course to test against")
	}
	courseID := int64(courses[0]["id"].(float64))
	var status int

	// Register for a course.
	status, _ = httpJSON(t, http.MethodPost, integrationRegistrationURL+"/register-course", studentToken,
		map[string]int64{"course_id": courseID})
	if status != http.StatusCreated {
		t.Fatalf("expected register-course to return 201, got %d", status)
	}

	// Confirm -> pending.
	status, _ = httpJSON(t, http.MethodPost, integrationRegistrationURL+"/confirm-registration", studentToken, nil)
	if status != http.StatusOK {
		t.Fatalf("expected confirm-registration to return 200, got %d", status)
	}

	status, lockBody := httpJSON(t, http.MethodGet, integrationRegistrationURL+"/registration-lock", studentToken, nil)
	if status != http.StatusOK || lockBody["status"] != "pending" {
		t.Fatalf("expected status 'pending' after confirming, got %d: %v", status, lockBody)
	}

	// Self-service edits are now rejected.
	status, _ = httpJSON(t, http.MethodPost, integrationRegistrationURL+"/unregister-course", studentToken,
		map[string]int64{"course_id": courseID})
	if status != http.StatusConflict {
		t.Fatalf("expected 409 trying to edit a locked selection, got %d", status)
	}

	// Advisor rejects -> unlocked.
	status, decideBody := httpJSON(t, http.MethodPost, integrationRegistrationURL+"/advisor/reject-registration", advisorToken,
		map[string]int64{"user_id": studentID})
	if status != http.StatusOK || decideBody["status"] != "rejected" {
		t.Fatalf("expected advisor reject to return status 'rejected', got %d: %v", status, decideBody)
	}

	// Student can edit again after rejection.
	status, _ = httpJSON(t, http.MethodPost, integrationRegistrationURL+"/unregister-course", studentToken,
		map[string]int64{"course_id": courseID})
	if status != http.StatusOK {
		t.Fatalf("expected the student to be able to edit again after a rejection, got %d", status)
	}

	// Re-register, re-confirm, advisor approves.
	httpJSON(t, http.MethodPost, integrationRegistrationURL+"/register-course", studentToken,
		map[string]int64{"course_id": courseID})
	httpJSON(t, http.MethodPost, integrationRegistrationURL+"/confirm-registration", studentToken, nil)
	status, decideBody = httpJSON(t, http.MethodPost, integrationRegistrationURL+"/advisor/approve-registration", advisorToken,
		map[string]int64{"user_id": studentID})
	if status != http.StatusOK || decideBody["status"] != "approved" {
		t.Fatalf("expected advisor approve to return status 'approved', got %d: %v", status, decideBody)
	}

	status, lockBody = httpJSON(t, http.MethodGet, integrationRegistrationURL+"/registration-lock", studentToken, nil)
	if status != http.StatusOK || lockBody["status"] != "approved" || lockBody["locked"] != true {
		t.Fatalf("expected the student to see status 'approved' and locked=true, got %d: %v", status, lockBody)
	}
}

// TestIntegrationCourseCapacityIsEnforced checks that once a course's seats
// are all taken, the next registration is rejected with a 409 instead of
// silently over-enrolling — the exact bug class the compensation logic in
// registerCourse/unregisterCourse exists to prevent. Rather than relying on
// whatever capacity gap happens to already exist in the seeded data (which
// makes the test flaky/order-dependent), it picks the course with the fewest
// remaining seats and fills that remainder itself with fresh students, so the
// "one seat left" scenario is deterministic no matter what ran before it.
func TestIntegrationCourseCapacityIsEnforced(t *testing.T) {
	courses := fetchCourses(t)
	if len(courses) == 0 {
		t.Fatalf("expected at least one seeded course to test against")
	}

	var targetID int64
	remaining := -1
	for _, c := range courses {
		capacity := int(c["capacity"].(float64))
		enrolled := int(c["enrolled_count"].(float64))
		open := capacity - enrolled
		if open <= 0 {
			continue
		}
		if remaining == -1 || open < remaining {
			remaining = open
			targetID = int64(c["id"].(float64))
		}
	}
	if targetID == 0 {
		t.Fatalf("expected at least one course with open seats to fill up")
	}
	// Filling more than ~30 seats via bcrypt-hashed registrations would make
	// this test slow for no extra confidence; skip only in that edge case.
	if remaining > 30 {
		t.Skip("cheapest-to-fill course still has too many open seats for a fast integration test")
	}

	// Fill every remaining seat with fresh students.
	for i := 0; i < remaining; i++ {
		filler, _ := registerTestUser(t, "student")
		status, body := httpJSON(t, http.MethodPost, integrationRegistrationURL+"/register-course", filler,
			map[string]int64{"course_id": targetID})
		if status != http.StatusCreated {
			t.Fatalf("expected filler registration %d/%d to succeed (201), got %d: %v", i+1, remaining, status, body)
		}
	}

	// The course is now full; one more student must be rejected.
	overflow, _ := registerTestUser(t, "student")
	status, body := httpJSON(t, http.MethodPost, integrationRegistrationURL+"/register-course", overflow,
		map[string]int64{"course_id": targetID})
	if status != http.StatusConflict {
		t.Fatalf("expected the overflow registration to be rejected with 409 once the course is full, got %d: %v", status, body)
	}
}
