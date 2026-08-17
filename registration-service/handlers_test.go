package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"strings"
	"sync"
	"testing"
)

// --- Test doubles for the downstream services (Auth, Course, Notification) ---
//
// Real tokens are opaque JWTs verified by Auth Service; in tests we use the
// convention "<role>:<userID>" as the bearer token and have the mock verifier
// parse it directly, so handler tests don't need a real JWT library.

func mockAuthServer(t *testing.T) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Token string `json:"token"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		parts := strings.SplitN(body.Token, ":", 2)
		if len(parts) != 2 || parts[0] == "invalid" {
			json.NewEncoder(w).Encode(map[string]interface{}{"valid": false})
			return
		}
		var userID int64
		fmt.Sscanf(parts[1], "%d", &userID)
		json.NewEncoder(w).Encode(map[string]interface{}{
			"valid":   true,
			"user_id": userID,
			"role":    parts[0],
		})
	}))
}

type mockCourse struct {
	ID               int64
	Code             string
	PrerequisiteCode string
	Capacity         int
	EnrolledCount    int
}

// mockCourseServer serves GET /courses/{id}, POST /courses/{id}/enroll,
// /courses/{id}/unenroll, and GET /courses?code= (used by the registration
// service's prerequisite lookup) against an in-memory course table the test
// owns, so each test can set up capacity/enrollment/prerequisite scenarios
// without a real DB.
func mockCourseServer(t *testing.T, courses map[int64]*mockCourse, internalSecret string) *httptest.Server {
	t.Helper()
	mux := http.NewServeMux()
	mux.HandleFunc("/courses", func(w http.ResponseWriter, r *http.Request) {
		code := r.URL.Query().Get("code")
		var results []map[string]interface{}
		for _, c := range courses {
			if code != "" && c.Code != code {
				continue
			}
			results = append(results, map[string]interface{}{
				"id":                c.ID,
				"code":              c.Code,
				"capacity":          c.Capacity,
				"enrolled_count":    c.EnrolledCount,
				"prerequisite_code": nil,
			})
		}
		json.NewEncoder(w).Encode(results)
	})
	mux.HandleFunc("/courses/", func(w http.ResponseWriter, r *http.Request) {
		path := strings.TrimPrefix(r.URL.Path, "/courses/")
		var id int64
		var action string
		if idx := strings.Index(path, "/"); idx >= 0 {
			fmt.Sscanf(path[:idx], "%d", &id)
			action = path[idx+1:]
		} else {
			fmt.Sscanf(path, "%d", &id)
		}

		c, ok := courses[id]

		switch action {
		case "enroll":
			if r.Header.Get("X-Internal-Secret") != internalSecret {
				w.WriteHeader(http.StatusForbidden)
				return
			}
			if !ok {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			if c.EnrolledCount >= c.Capacity {
				w.WriteHeader(http.StatusConflict)
				return
			}
			c.EnrolledCount++
			w.WriteHeader(http.StatusOK)
		case "unenroll":
			if r.Header.Get("X-Internal-Secret") != internalSecret {
				w.WriteHeader(http.StatusForbidden)
				return
			}
			if !ok {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			if c.EnrolledCount > 0 {
				c.EnrolledCount--
			}
			w.WriteHeader(http.StatusOK)
		default:
			if !ok {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			var prereq interface{}
			if c.PrerequisiteCode != "" {
				prereq = c.PrerequisiteCode
			}
			json.NewEncoder(w).Encode(map[string]interface{}{
				"id":                c.ID,
				"code":              c.Code,
				"capacity":          c.Capacity,
				"enrolled_count":    c.EnrolledCount,
				"prerequisite_code": prereq,
			})
		}
	})
	return httptest.NewServer(mux)
}

func mockNotificationServer(t *testing.T) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
}

// testHarness wires a Server against mock downstream services and an
// isolated SQLite DB, and tears everything down when the test finishes.
type testHarness struct {
	Server  *Server
	Courses map[int64]*mockCourse
}

func newTestHarness(t *testing.T) *testHarness {
	t.Helper()
	const internalSecret = "test-secret"

	authSrv := mockAuthServer(t)
	t.Cleanup(authSrv.Close)

	courses := map[int64]*mockCourse{
		1: {ID: 1, Code: "C1", Capacity: 2, EnrolledCount: 0},
		2: {ID: 2, Code: "C2", Capacity: 1, EnrolledCount: 1}, // full
		3: {ID: 3, Code: "C3", Capacity: 5, EnrolledCount: 0}, // prerequisite for C4
		4: {ID: 4, Code: "C4", Capacity: 5, EnrolledCount: 0, PrerequisiteCode: "C3"},
	}
	courseSrv := mockCourseServer(t, courses, internalSecret)
	t.Cleanup(courseSrv.Close)

	notifSrv := mockNotificationServer(t)
	t.Cleanup(notifSrv.Close)

	db := newTestDB(t)

	server := &Server{
		DB: db,
		Clients: &Clients{
			HTTP:                        http.DefaultClient,
			AuthServiceURL:              authSrv.URL,
			CourseServiceURL:            courseSrv.URL,
			NotificationServiceURL:      notifSrv.URL,
			CourseServiceInternalSecret: internalSecret,
		},
	}
	return &testHarness{Server: server, Courses: courses}
}

func doRequest(handler http.HandlerFunc, method, token string, body interface{}) *httptest.ResponseRecorder {
	var reader *bytes.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		reader = bytes.NewReader(b)
	} else {
		reader = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, "/", reader)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	handler(rec, req)
	return rec
}

func TestRegisterCourseHandler(t *testing.T) {
	t.Run("success", func(t *testing.T) {
		h := newTestHarness(t)
		rec := doRequest(h.Server.RegisterCourseHandler, http.MethodPost, "student:1", registerCourseRequest{CourseID: 1})
		if rec.Code != http.StatusCreated {
			t.Fatalf("expected 201, got %d: %s", rec.Code, rec.Body.String())
		}
		if h.Courses[1].EnrolledCount != 1 {
			t.Fatalf("expected course-service enrolled_count to be incremented, got %d", h.Courses[1].EnrolledCount)
		}
	})

	t.Run("course full", func(t *testing.T) {
		h := newTestHarness(t)
		rec := doRequest(h.Server.RegisterCourseHandler, http.MethodPost, "student:1", registerCourseRequest{CourseID: 2})
		if rec.Code != http.StatusConflict {
			t.Fatalf("expected 409 for a full course, got %d: %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("already registered", func(t *testing.T) {
		h := newTestHarness(t)
		doRequest(h.Server.RegisterCourseHandler, http.MethodPost, "student:1", registerCourseRequest{CourseID: 1})
		rec := doRequest(h.Server.RegisterCourseHandler, http.MethodPost, "student:1", registerCourseRequest{CourseID: 1})
		if rec.Code != http.StatusConflict {
			t.Fatalf("expected 409 for duplicate registration, got %d: %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("rejects non-student role", func(t *testing.T) {
		h := newTestHarness(t)
		rec := doRequest(h.Server.RegisterCourseHandler, http.MethodPost, "advisor:9", registerCourseRequest{CourseID: 1})
		if rec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for an advisor calling the student endpoint, got %d", rec.Code)
		}
	})

	t.Run("rejects missing token", func(t *testing.T) {
		h := newTestHarness(t)
		rec := doRequest(h.Server.RegisterCourseHandler, http.MethodPost, "", registerCourseRequest{CourseID: 1})
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("expected 401 with no bearer token, got %d", rec.Code)
		}
	})

	t.Run("rejects when selection is locked", func(t *testing.T) {
		h := newTestHarness(t)
		doRequest(h.Server.RegisterCourseHandler, http.MethodPost, "student:1", registerCourseRequest{CourseID: 1})
		doRequest(h.Server.ConfirmRegistrationHandler, http.MethodPost, "student:1", nil)

		rec := doRequest(h.Server.RegisterCourseHandler, http.MethodPost, "student:1", registerCourseRequest{CourseID: 1})
		if rec.Code != http.StatusConflict {
			t.Fatalf("expected 409 once selection is confirmed and locked, got %d: %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("rejects registration when the prerequisite is not met", func(t *testing.T) {
		h := newTestHarness(t)
		rec := doRequest(h.Server.RegisterCourseHandler, http.MethodPost, "student:1", registerCourseRequest{CourseID: 4})
		if rec.Code != http.StatusConflict {
			t.Fatalf("expected 409 for an unmet prerequisite, got %d: %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("allows registration once the prerequisite is registered", func(t *testing.T) {
		h := newTestHarness(t)
		doRequest(h.Server.RegisterCourseHandler, http.MethodPost, "student:1", registerCourseRequest{CourseID: 3})
		rec := doRequest(h.Server.RegisterCourseHandler, http.MethodPost, "student:1", registerCourseRequest{CourseID: 4})
		if rec.Code != http.StatusCreated {
			t.Fatalf("expected 201 once the prerequisite is satisfied, got %d: %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("enforces max registrations per student", func(t *testing.T) {
		h := newTestHarness(t)
		// Pre-fill the student up to the cap directly in the DB (cheaper than
		// registering through 18 distinct mock courses).
		for i := int64(0); i < MaxRegistrationsPerStudent; i++ {
			if _, err := InsertRegistration(h.Server.DB, 1, 1000+i, "confirmed"); err != nil {
				t.Fatalf("seed insert failed: %v", err)
			}
		}
		rec := doRequest(h.Server.RegisterCourseHandler, http.MethodPost, "student:1", registerCourseRequest{CourseID: 1})
		if rec.Code != http.StatusConflict {
			t.Fatalf("expected 409 once the student is at the registration cap, got %d: %s", rec.Code, rec.Body.String())
		}
	})

	// Regression test for a real bug found via k6 load testing (see
	// docs/measurements.md): two concurrent register-course requests for the
	// same (user, course) can both pass the upfront RegistrationExists check
	// before either INSERTs. Only one INSERT can win the UNIQUE constraint;
	// the loser used to surface as an unhandled 500 instead of 409.
	t.Run("concurrent registration for the same user+course never 500s", func(t *testing.T) {
		h := newTestHarness(t)
		const attempts = 8

		var wg sync.WaitGroup
		codes := make([]int, attempts)
		for i := 0; i < attempts; i++ {
			wg.Add(1)
			go func(i int) {
				defer wg.Done()
				rec := doRequest(h.Server.RegisterCourseHandler, http.MethodPost, "student:1", registerCourseRequest{CourseID: 1})
				codes[i] = rec.Code
			}(i)
		}
		wg.Wait()

		created, conflicts := 0, 0
		for _, code := range codes {
			switch code {
			case http.StatusCreated:
				created++
			case http.StatusConflict:
				conflicts++
			default:
				t.Fatalf("unexpected status %d racing concurrent registrations for the same course (want only 201/409)", code)
			}
		}
		if created != 1 {
			t.Fatalf("expected exactly 1 of %d concurrent registrations to win with 201, got %d (conflicts=%d)", attempts, created, conflicts)
		}
		if conflicts != attempts-1 {
			t.Fatalf("expected the remaining %d attempts to lose with 409, got %d", attempts-1, conflicts)
		}

		regs, err := ListRegistrationsForUser(h.Server.DB, 1)
		if err != nil {
			t.Fatalf("ListRegistrationsForUser error: %v", err)
		}
		if len(regs) != 1 {
			t.Fatalf("expected exactly one surviving registration row, got %d", len(regs))
		}
	})
}

func TestUnregisterCourseHandler(t *testing.T) {
	t.Run("success", func(t *testing.T) {
		h := newTestHarness(t)
		doRequest(h.Server.RegisterCourseHandler, http.MethodPost, "student:1", registerCourseRequest{CourseID: 1})

		rec := doRequest(h.Server.UnregisterCourseHandler, http.MethodPost, "student:1", registerCourseRequest{CourseID: 1})
		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
		}
		if h.Courses[1].EnrolledCount != 0 {
			t.Fatalf("expected enrolled_count to be decremented back to 0, got %d", h.Courses[1].EnrolledCount)
		}
	})

	t.Run("rejects when selection is locked", func(t *testing.T) {
		h := newTestHarness(t)
		doRequest(h.Server.RegisterCourseHandler, http.MethodPost, "student:1", registerCourseRequest{CourseID: 1})
		doRequest(h.Server.ConfirmRegistrationHandler, http.MethodPost, "student:1", nil)

		rec := doRequest(h.Server.UnregisterCourseHandler, http.MethodPost, "student:1", registerCourseRequest{CourseID: 1})
		if rec.Code != http.StatusConflict {
			t.Fatalf("expected 409 once selection is confirmed and locked, got %d: %s", rec.Code, rec.Body.String())
		}
	})
}

func TestConfirmAndAdvisorDecisionFlow(t *testing.T) {
	h := newTestHarness(t)
	doRequest(h.Server.RegisterCourseHandler, http.MethodPost, "student:1", registerCourseRequest{CourseID: 1})

	// Confirm -> pending.
	rec := doRequest(h.Server.ConfirmRegistrationHandler, http.MethodPost, "student:1", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on confirm, got %d: %s", rec.Code, rec.Body.String())
	}

	rec = doRequest(h.Server.RegistrationLockStatusHandler, http.MethodGet, "student:1", nil)
	assertJSONField(t, rec, "status", "pending")

	// A non-advisor cannot approve.
	rec = doRequest(h.Server.AdvisorApproveRegistrationHandler, http.MethodPost, "student:1", advisorDecisionRequest{UserID: 1})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when a student calls the advisor endpoint, got %d", rec.Code)
	}

	// Reject -> unlocked, student can edit again.
	rec = doRequest(h.Server.AdvisorRejectRegistrationHandler, http.MethodPost, "advisor:9", advisorDecisionRequest{UserID: 1})
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on reject, got %d: %s", rec.Code, rec.Body.String())
	}
	assertJSONField(t, rec, "status", "rejected")

	rec = doRequest(h.Server.UnregisterCourseHandler, http.MethodPost, "student:1", registerCourseRequest{CourseID: 1})
	if rec.Code != http.StatusOK {
		t.Fatalf("expected the student to be able to edit again after a rejection, got %d: %s", rec.Code, rec.Body.String())
	}

	// Re-confirm and approve.
	doRequest(h.Server.RegisterCourseHandler, http.MethodPost, "student:1", registerCourseRequest{CourseID: 1})
	doRequest(h.Server.ConfirmRegistrationHandler, http.MethodPost, "student:1", nil)
	rec = doRequest(h.Server.AdvisorApproveRegistrationHandler, http.MethodPost, "advisor:9", advisorDecisionRequest{UserID: 1})
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on approve, got %d: %s", rec.Code, rec.Body.String())
	}
	assertJSONField(t, rec, "status", "approved")

	// Deciding again on an already-decided selection is a conflict.
	rec = doRequest(h.Server.AdvisorApproveRegistrationHandler, http.MethodPost, "advisor:9", advisorDecisionRequest{UserID: 1})
	if rec.Code != http.StatusConflict {
		t.Fatalf("expected 409 when approving an already-approved selection, got %d: %s", rec.Code, rec.Body.String())
	}

	// An advisor can look up the student's status by user_id.
	req := httptest.NewRequest(http.MethodGet, "/registration-lock?user_id=1", nil)
	req.Header.Set("Authorization", "Bearer advisor:9")
	rec2 := httptest.NewRecorder()
	h.Server.RegistrationLockStatusHandler(rec2, req)
	assertJSONField(t, rec2, "status", "approved")
}

func TestAdvisorReopenRegistration(t *testing.T) {
	h := newTestHarness(t)

	t.Run("rejects reopening a student with no approved selection", func(t *testing.T) {
		rec := doRequest(h.Server.AdvisorReopenRegistrationHandler, http.MethodPost, "advisor:9", advisorDecisionRequest{UserID: 99})
		if rec.Code != http.StatusConflict {
			t.Fatalf("expected 409 for a student with nothing approved, got %d: %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("reopening an approved selection resets status to none without dropping the student's courses", func(t *testing.T) {
		doRequest(h.Server.RegisterCourseHandler, http.MethodPost, "student:2", registerCourseRequest{CourseID: 1})
		doRequest(h.Server.ConfirmRegistrationHandler, http.MethodPost, "student:2", nil)
		doRequest(h.Server.AdvisorApproveRegistrationHandler, http.MethodPost, "advisor:9", advisorDecisionRequest{UserID: 2})

		rec := doRequest(h.Server.AdvisorReopenRegistrationHandler, http.MethodPost, "advisor:9", advisorDecisionRequest{UserID: 2})
		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 reopening an approved selection, got %d: %s", rec.Code, rec.Body.String())
		}
		assertJSONField(t, rec, "status", "none")

		// The student's prior registration should still be there — reopening
		// unlocks editing, it doesn't wipe the course list.
		rec = doRequest(h.Server.MyRegistrationsHandler, http.MethodGet, "student:2", nil)
		var regs []Registration
		if err := json.Unmarshal(rec.Body.Bytes(), &regs); err != nil {
			t.Fatalf("failed to parse registrations: %v", err)
		}
		if len(regs) != 1 || regs[0].CourseID != 1 {
			t.Fatalf("expected the prior registration to survive reopening, got %+v", regs)
		}

		// The student can now self-service edit and unregister again.
		rec = doRequest(h.Server.UnregisterCourseHandler, http.MethodPost, "student:2", registerCourseRequest{CourseID: 1})
		if rec.Code != http.StatusOK {
			t.Fatalf("expected the student to be unlocked after reopening, got %d: %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("a non-advisor cannot reopen", func(t *testing.T) {
		rec := doRequest(h.Server.AdvisorReopenRegistrationHandler, http.MethodPost, "student:1", advisorDecisionRequest{UserID: 1})
		if rec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 when a student calls the advisor-only endpoint, got %d", rec.Code)
		}
	})
}

func TestAdvisorEditRegistration(t *testing.T) {
	t.Run("advisor can add a course while the selection is pending", func(t *testing.T) {
		h := newTestHarness(t)
		doRequest(h.Server.RegisterCourseHandler, http.MethodPost, "student:1", registerCourseRequest{CourseID: 1})
		doRequest(h.Server.ConfirmRegistrationHandler, http.MethodPost, "student:1", nil)

		rec := doRequest(h.Server.AdvisorAddRegistrationHandler, http.MethodPost, "advisor:9", advisorEditRequest{UserID: 1, CourseID: 3})
		if rec.Code != http.StatusCreated {
			t.Fatalf("expected 201 when an advisor adds a course to a pending selection, got %d: %s", rec.Code, rec.Body.String())
		}

		rec = doRequest(h.Server.MyRegistrationsHandler, http.MethodGet, "student:1", nil)
		var regs []Registration
		if err := json.Unmarshal(rec.Body.Bytes(), &regs); err != nil {
			t.Fatalf("failed to parse registrations: %v", err)
		}
		if len(regs) != 2 {
			t.Fatalf("expected 2 registrations after the advisor's addition, got %+v", regs)
		}
	})

	t.Run("advisor can remove a course while the selection is pending", func(t *testing.T) {
		h := newTestHarness(t)
		doRequest(h.Server.RegisterCourseHandler, http.MethodPost, "student:1", registerCourseRequest{CourseID: 1})
		doRequest(h.Server.ConfirmRegistrationHandler, http.MethodPost, "student:1", nil)

		rec := doRequest(h.Server.AdvisorRemoveRegistrationHandler, http.MethodPost, "advisor:9", advisorEditRequest{UserID: 1, CourseID: 1})
		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 when an advisor removes a course from a pending selection, got %d: %s", rec.Code, rec.Body.String())
		}
		if h.Courses[1].EnrolledCount != 0 {
			t.Fatalf("expected the seat to be released back to course-service, got enrolled_count=%d", h.Courses[1].EnrolledCount)
		}
	})

	t.Run("advisor cannot edit a selection that hasn't been submitted yet", func(t *testing.T) {
		h := newTestHarness(t)
		doRequest(h.Server.RegisterCourseHandler, http.MethodPost, "student:1", registerCourseRequest{CourseID: 1})
		// No ConfirmRegistrationHandler call -> status stays "none".

		rec := doRequest(h.Server.AdvisorAddRegistrationHandler, http.MethodPost, "advisor:9", advisorEditRequest{UserID: 1, CourseID: 3})
		if rec.Code != http.StatusConflict {
			t.Fatalf("expected 409 editing an unsubmitted selection, got %d: %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("advisor cannot edit a selection that is already approved", func(t *testing.T) {
		h := newTestHarness(t)
		doRequest(h.Server.RegisterCourseHandler, http.MethodPost, "student:1", registerCourseRequest{CourseID: 1})
		doRequest(h.Server.ConfirmRegistrationHandler, http.MethodPost, "student:1", nil)
		doRequest(h.Server.AdvisorApproveRegistrationHandler, http.MethodPost, "advisor:9", advisorDecisionRequest{UserID: 1})

		rec := doRequest(h.Server.AdvisorAddRegistrationHandler, http.MethodPost, "advisor:9", advisorEditRequest{UserID: 1, CourseID: 3})
		if rec.Code != http.StatusConflict {
			t.Fatalf("expected 409 editing an already-approved selection, got %d: %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("a non-advisor cannot use the edit endpoints", func(t *testing.T) {
		h := newTestHarness(t)
		rec := doRequest(h.Server.AdvisorAddRegistrationHandler, http.MethodPost, "student:1", advisorEditRequest{UserID: 1, CourseID: 3})
		if rec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 when a student calls the advisor-only endpoint, got %d", rec.Code)
		}
	})
}

func assertJSONField(t *testing.T, rec *httptest.ResponseRecorder, field, want string) {
	t.Helper()
	var got map[string]interface{}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("failed to parse JSON response %q: %v", rec.Body.String(), err)
	}
	if got[field] != want {
		dump, _ := httputil.DumpResponse(rec.Result(), true)
		t.Fatalf("expected %s=%q, got %v (full response: %s)", field, want, got[field], dump)
	}
}
