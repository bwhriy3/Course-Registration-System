package main

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
)

const MaxRegistrationsPerStudent = 18

type Server struct {
	DB      *sql.DB
	Clients *Clients
}

func writeJSON(w http.ResponseWriter, status int, payload interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, detail string) {
	writeJSON(w, status, map[string]string{"detail": detail})
}

func (s *Server) HealthHandler(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok", "service": "registration-service"})
}

type registerCourseRequest struct {
	CourseID int64 `json:"course_id"`
}

func extractBearerToken(r *http.Request) string {
	authHeader := r.Header.Get("Authorization")
	if authHeader == "" {
		return ""
	}
	parts := strings.SplitN(authHeader, " ", 2)
	if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") {
		return ""
	}
	return parts[1]
}

func (s *Server) registerCourse(userID, courseID int64) (*Registration, int, string) {
	alreadyRegistered, err := RegistrationExists(s.DB, userID, courseID)
	if err != nil {
		logger.Printf("db lookup error: %v", err)
		return nil, http.StatusInternalServerError, "failed to check existing registration"
	}
	if alreadyRegistered {
		return nil, http.StatusConflict, "already registered for this course"
	}

	regCount, err := CountRegistrationsForUser(s.DB, userID)
	if err != nil {
		logger.Printf("db count error: %v", err)
		return nil, http.StatusInternalServerError, "failed to check registration count"
	}
	if regCount >= MaxRegistrationsPerStudent {
		return nil, http.StatusConflict, "maximum number of registered courses reached"
	}

	courseInfo, status, err := s.Clients.GetCourse(courseID)
	if err != nil {
		logger.Printf("course lookup error: %v", err)
		return nil, http.StatusServiceUnavailable, "course service unavailable"
	}
	if status == http.StatusNotFound || courseInfo == nil {
		return nil, http.StatusNotFound, "course not found"
	}
	if courseInfo.EnrolledCount >= courseInfo.Capacity {
		return nil, http.StatusConflict, "course is full"
	}

	if courseInfo.PrerequisiteCode != nil && *courseInfo.PrerequisiteCode != "" {
		prereqCourse, err := s.Clients.GetCourseByCode(*courseInfo.PrerequisiteCode)
		if err != nil {
			logger.Printf("prerequisite lookup error: %v", err)
			return nil, http.StatusServiceUnavailable, "course service unavailable"
		}
		if prereqCourse == nil {
			logger.Printf("prerequisite code %q for course %d does not resolve to a course; skipping check", *courseInfo.PrerequisiteCode, courseID)
		} else {
			met, err := RegistrationExists(s.DB, userID, prereqCourse.ID)
			if err != nil {
				logger.Printf("db lookup error: %v", err)
				return nil, http.StatusInternalServerError, "failed to check prerequisite"
			}
			if !met {
				return nil, http.StatusConflict, "prerequisite not met: requires " + *courseInfo.PrerequisiteCode
			}
		}
	}

	enrollStatus, err := s.Clients.EnrollInCourse(courseID)
	if err != nil {
		logger.Printf("enroll error: %v", err)
		return nil, http.StatusServiceUnavailable, "course service unavailable"
	}
	if enrollStatus == http.StatusConflict {
		return nil, http.StatusConflict, "course is full"
	}
	if enrollStatus != http.StatusOK {
		return nil, http.StatusBadGateway, "failed to enroll in course"
	}

	reg, err := InsertRegistration(s.DB, userID, courseID, "confirmed")
	if err != nil {
		logger.Printf("db insert error: %v", err)
		if _, unenrollErr := s.Clients.UnenrollFromCourse(courseID); unenrollErr != nil {
			logger.Printf("compensating unenroll failed after insert error: %v", unenrollErr)
		}
		if IsUniqueConstraintError(err) {
			return nil, http.StatusConflict, "already registered for this course"
		}
		return nil, http.StatusInternalServerError, "failed to save registration"
	}

	if err := s.Clients.NotifyRegistration(userID, courseID); err != nil {
		logger.Printf("notification failed (non-fatal): %v", err)
	}

	logger.Printf("registration confirmed: user_id=%d course_id=%d", userID, courseID)
	return reg, http.StatusCreated, ""
}

func (s *Server) unregisterCourse(userID, courseID int64) (int, string) {
	if _, err := s.Clients.UnenrollFromCourse(courseID); err != nil {
		logger.Printf("unenroll error: %v", err)
		return http.StatusServiceUnavailable, "course service unavailable"
	}

	deleted, err := DeleteRegistration(s.DB, userID, courseID)
	if err != nil {
		logger.Printf("db delete error: %v", err)
		if _, enrollErr := s.Clients.EnrollInCourse(courseID); enrollErr != nil {
			logger.Printf("compensating enroll failed after delete error: %v", enrollErr)
		}
		return http.StatusInternalServerError, "failed to remove registration"
	}
	if !deleted {
		if _, enrollErr := s.Clients.EnrollInCourse(courseID); enrollErr != nil {
			logger.Printf("compensating enroll failed after not-found: %v", enrollErr)
		}
		return http.StatusNotFound, "not registered for this course"
	}

	logger.Printf("registration removed: user_id=%d course_id=%d", userID, courseID)
	return http.StatusOK, ""
}

func (s *Server) RegisterCourseHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	token := extractBearerToken(r)
	if token == "" {
		writeError(w, http.StatusUnauthorized, "missing bearer token")
		return
	}

	var req registerCourseRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.CourseID == 0 {
		writeError(w, http.StatusBadRequest, "course_id is required")
		return
	}

	verifyResp, err := s.Clients.VerifyToken(token)
	if err != nil {
		logger.Printf("auth verification error: %v", err)
		writeError(w, http.StatusServiceUnavailable, "auth service unavailable")
		return
	}
	if !verifyResp.Valid || verifyResp.UserID == nil {
		writeError(w, http.StatusUnauthorized, "invalid or expired token")
		return
	}
	if verifyResp.Role != "student" {
		writeError(w, http.StatusForbidden, "only students can register for courses")
		return
	}
	userID := *verifyResp.UserID

	locked, err := IsRegistrationLocked(s.DB, userID)
	if err != nil {
		logger.Printf("lock lookup error: %v", err)
		writeError(w, http.StatusInternalServerError, "failed to check registration lock")
		return
	}
	if locked {
		writeError(w, http.StatusConflict, "registration is confirmed and locked, contact your advisor for changes")
		return
	}

	reg, status, detail := s.registerCourse(userID, req.CourseID)
	if detail != "" {
		writeError(w, status, detail)
		return
	}
	writeJSON(w, status, reg)
}

func (s *Server) UnregisterCourseHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost && r.Method != http.MethodDelete {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	token := extractBearerToken(r)
	if token == "" {
		writeError(w, http.StatusUnauthorized, "missing bearer token")
		return
	}

	var req registerCourseRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.CourseID == 0 {
		writeError(w, http.StatusBadRequest, "course_id is required")
		return
	}

	verifyResp, err := s.Clients.VerifyToken(token)
	if err != nil {
		logger.Printf("auth verification error: %v", err)
		writeError(w, http.StatusServiceUnavailable, "auth service unavailable")
		return
	}
	if !verifyResp.Valid || verifyResp.UserID == nil {
		writeError(w, http.StatusUnauthorized, "invalid or expired token")
		return
	}
	if verifyResp.Role != "student" {
		writeError(w, http.StatusForbidden, "only students can unregister from courses")
		return
	}
	userID := *verifyResp.UserID

	locked, err := IsRegistrationLocked(s.DB, userID)
	if err != nil {
		logger.Printf("lock lookup error: %v", err)
		writeError(w, http.StatusInternalServerError, "failed to check registration lock")
		return
	}
	if locked {
		writeError(w, http.StatusConflict, "registration is confirmed and locked, contact your advisor for changes")
		return
	}

	status, detail := s.unregisterCourse(userID, req.CourseID)
	if detail != "" {
		writeError(w, status, detail)
		return
	}
	writeJSON(w, status, map[string]string{"detail": "unregistered"})
}

func (s *Server) ConfirmRegistrationHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	token := extractBearerToken(r)
	if token == "" {
		writeError(w, http.StatusUnauthorized, "missing bearer token")
		return
	}
	verifyResp, err := s.Clients.VerifyToken(token)
	if err != nil {
		logger.Printf("auth verification error: %v", err)
		writeError(w, http.StatusServiceUnavailable, "auth service unavailable")
		return
	}
	if !verifyResp.Valid || verifyResp.UserID == nil {
		writeError(w, http.StatusUnauthorized, "invalid or expired token")
		return
	}
	if verifyResp.Role != "student" {
		writeError(w, http.StatusForbidden, "only students can confirm their registration")
		return
	}

	if err := LockRegistration(s.DB, *verifyResp.UserID); err != nil {
		logger.Printf("db lock error: %v", err)
		writeError(w, http.StatusInternalServerError, "failed to confirm registration")
		return
	}

	logger.Printf("registration locked: user_id=%d", *verifyResp.UserID)
	writeJSON(w, http.StatusOK, map[string]bool{"locked": true})
}

func (s *Server) RegistrationLockStatusHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	token := extractBearerToken(r)
	if token == "" {
		writeError(w, http.StatusUnauthorized, "missing bearer token")
		return
	}
	verifyResp, err := s.Clients.VerifyToken(token)
	if err != nil {
		logger.Printf("auth verification error: %v", err)
		writeError(w, http.StatusServiceUnavailable, "auth service unavailable")
		return
	}
	if !verifyResp.Valid || verifyResp.UserID == nil {
		writeError(w, http.StatusUnauthorized, "invalid or expired token")
		return
	}

	targetUserID := *verifyResp.UserID
	if verifyResp.Role == "advisor" {
		if raw := r.URL.Query().Get("user_id"); raw != "" {
			parsed, err := strconv.ParseInt(raw, 10, 64)
			if err != nil || parsed == 0 {
				writeError(w, http.StatusBadRequest, "invalid user_id")
				return
			}
			targetUserID = parsed
		}
	}

	locked, err := IsRegistrationLocked(s.DB, targetUserID)
	if err != nil {
		logger.Printf("lock lookup error: %v", err)
		writeError(w, http.StatusInternalServerError, "failed to check registration lock")
		return
	}
	status, err := GetRegistrationStatus(s.DB, targetUserID)
	if err != nil {
		logger.Printf("status lookup error: %v", err)
		writeError(w, http.StatusInternalServerError, "failed to check registration status")
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"locked": locked, "status": status})
}

func (s *Server) MyRegistrationsHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	token := extractBearerToken(r)
	if token == "" {
		writeError(w, http.StatusUnauthorized, "missing bearer token")
		return
	}

	verifyResp, err := s.Clients.VerifyToken(token)
	if err != nil {
		logger.Printf("auth verification error: %v", err)
		writeError(w, http.StatusServiceUnavailable, "auth service unavailable")
		return
	}
	if !verifyResp.Valid || verifyResp.UserID == nil {
		writeError(w, http.StatusUnauthorized, "invalid or expired token")
		return
	}

	regs, err := ListRegistrationsForUser(s.DB, *verifyResp.UserID)
	if err != nil {
		logger.Printf("db query error: %v", err)
		writeError(w, http.StatusInternalServerError, "failed to load registrations")
		return
	}

	writeJSON(w, http.StatusOK, regs)
}

func (s *Server) verifyAdvisor(r *http.Request) (int64, int, string) {
	token := extractBearerToken(r)
	if token == "" {
		return 0, http.StatusUnauthorized, "missing bearer token"
	}
	verifyResp, err := s.Clients.VerifyToken(token)
	if err != nil {
		logger.Printf("auth verification error: %v", err)
		return 0, http.StatusServiceUnavailable, "auth service unavailable"
	}
	if !verifyResp.Valid || verifyResp.UserID == nil {
		return 0, http.StatusUnauthorized, "invalid or expired token"
	}
	if verifyResp.Role != "advisor" {
		return 0, http.StatusForbidden, "only advisors can access this endpoint"
	}
	return *verifyResp.UserID, 0, ""
}

func (s *Server) StudentRegistrationsHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	if _, status, detail := s.verifyAdvisor(r); detail != "" {
		writeError(w, status, detail)
		return
	}

	studentID, err := strconv.ParseInt(r.URL.Query().Get("user_id"), 10, 64)
	if err != nil || studentID == 0 {
		writeError(w, http.StatusBadRequest, "user_id query parameter is required")
		return
	}

	regs, err := ListRegistrationsForUser(s.DB, studentID)
	if err != nil {
		logger.Printf("db query error: %v", err)
		writeError(w, http.StatusInternalServerError, "failed to load registrations")
		return
	}

	writeJSON(w, http.StatusOK, regs)
}

type advisorDecisionRequest struct {
	UserID int64 `json:"user_id"`
}

func (s *Server) AdvisorApproveRegistrationHandler(w http.ResponseWriter, r *http.Request) {
	s.decideRegistration(w, r, true)
}

func (s *Server) AdvisorRejectRegistrationHandler(w http.ResponseWriter, r *http.Request) {
	s.decideRegistration(w, r, false)
}

func (s *Server) decideRegistration(w http.ResponseWriter, r *http.Request, approve bool) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if _, status, detail := s.verifyAdvisor(r); detail != "" {
		writeError(w, status, detail)
		return
	}

	var req advisorDecisionRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.UserID == 0 {
		writeError(w, http.StatusBadRequest, "user_id is required")
		return
	}

	applied, err := DecideRegistration(s.DB, req.UserID, approve)
	if err != nil {
		logger.Printf("db decision error: %v", err)
		writeError(w, http.StatusInternalServerError, "failed to record decision")
		return
	}
	if !applied {
		writeError(w, http.StatusConflict, "student has no pending confirmed selection")
		return
	}

	verb := "rejected"
	if approve {
		verb = "approved"
	}
	logger.Printf("registration %s: user_id=%d", verb, req.UserID)
	status, err := GetRegistrationStatus(s.DB, req.UserID)
	if err != nil {
		logger.Printf("status lookup error: %v", err)
		writeError(w, http.StatusInternalServerError, "failed to load updated status")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": status})
}

func (s *Server) AdvisorReopenRegistrationHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if _, status, detail := s.verifyAdvisor(r); detail != "" {
		writeError(w, status, detail)
		return
	}

	var req advisorDecisionRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.UserID == 0 {
		writeError(w, http.StatusBadRequest, "user_id is required")
		return
	}

	applied, err := ReopenRegistration(s.DB, req.UserID)
	if err != nil {
		logger.Printf("db reopen error: %v", err)
		writeError(w, http.StatusInternalServerError, "failed to reopen registration")
		return
	}
	if !applied {
		writeError(w, http.StatusConflict, "student has no approved selection to reopen")
		return
	}

	logger.Printf("registration reopened: user_id=%d", req.UserID)
	writeJSON(w, http.StatusOK, map[string]string{"status": "none"})
}

type advisorEditRequest struct {
	UserID   int64 `json:"user_id"`
	CourseID int64 `json:"course_id"`
}

func requirePendingSelection(db *sql.DB, userID int64) (int, string) {
	status, err := GetRegistrationStatus(db, userID)
	if err != nil {
		logger.Printf("status lookup error: %v", err)
		return http.StatusInternalServerError, "failed to check registration status"
	}
	if status != LockStatusPending {
		return http.StatusConflict, "student's selection is not pending advisor review"
	}
	return 0, ""
}

func (s *Server) AdvisorAddRegistrationHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if _, status, detail := s.verifyAdvisor(r); detail != "" {
		writeError(w, status, detail)
		return
	}

	var req advisorEditRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.UserID == 0 || req.CourseID == 0 {
		writeError(w, http.StatusBadRequest, "user_id and course_id are required")
		return
	}

	if status, detail := requirePendingSelection(s.DB, req.UserID); detail != "" {
		writeError(w, status, detail)
		return
	}

	reg, status, detail := s.registerCourse(req.UserID, req.CourseID)
	if detail != "" {
		writeError(w, status, detail)
		return
	}
	logger.Printf("advisor added course: user_id=%d course_id=%d", req.UserID, req.CourseID)
	writeJSON(w, status, reg)
}

func (s *Server) AdvisorRemoveRegistrationHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost && r.Method != http.MethodDelete {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if _, status, detail := s.verifyAdvisor(r); detail != "" {
		writeError(w, status, detail)
		return
	}

	var req advisorEditRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.UserID == 0 || req.CourseID == 0 {
		writeError(w, http.StatusBadRequest, "user_id and course_id are required")
		return
	}

	if status, detail := requirePendingSelection(s.DB, req.UserID); detail != "" {
		writeError(w, status, detail)
		return
	}

	status, detail := s.unregisterCourse(req.UserID, req.CourseID)
	if detail != "" {
		writeError(w, status, detail)
		return
	}
	logger.Printf("advisor removed course: user_id=%d course_id=%d", req.UserID, req.CourseID)
	writeJSON(w, status, map[string]string{"detail": "removed"})
}
