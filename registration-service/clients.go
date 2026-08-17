package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
)

type Clients struct {
	HTTP                        *http.Client
	AuthServiceURL              string
	CourseServiceURL            string
	NotificationServiceURL      string
	CourseServiceInternalSecret string
}

func NewClients(cfg Config) *Clients {
	return &Clients{
		HTTP:                        &http.Client{Timeout: cfg.HTTPClientTimeout},
		AuthServiceURL:              cfg.AuthServiceURL,
		CourseServiceURL:            cfg.CourseServiceURL,
		NotificationServiceURL:      cfg.NotificationServiceURL,
		CourseServiceInternalSecret: cfg.CourseServiceInternalSecret,
	}
}

type verifyTokenResponse struct {
	Valid  bool    `json:"valid"`
	UserID *int64  `json:"user_id"`
	Email  *string `json:"email"`
	Role   string  `json:"role"`
}

// VerifyToken asks Auth Service to validate a JWT.
func (c *Clients) VerifyToken(token string) (*verifyTokenResponse, error) {
	body, _ := json.Marshal(map[string]string{"token": token})
	req, err := http.NewRequest(http.MethodPost, c.AuthServiceURL+"/verify-token", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, fmt.Errorf("auth service unreachable: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("auth service returned status %d", resp.StatusCode)
	}

	var result verifyTokenResponse
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, err
	}
	return &result, nil
}

type course struct {
	ID               int64   `json:"id"`
	Code             string  `json:"code"`
	Name             string  `json:"name"`
	Capacity         int     `json:"capacity"`
	EnrolledCount    int     `json:"enrolled_count"`
	PrerequisiteCode *string `json:"prerequisite_code"`
}

// GetCourse fetches course details from Course Service.
func (c *Clients) GetCourse(courseID int64) (*course, int, error) {
	url := fmt.Sprintf("%s/courses/%d", c.CourseServiceURL, courseID)
	resp, err := c.HTTP.Get(url)
	if err != nil {
		return nil, 0, fmt.Errorf("course service unreachable: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusNotFound {
		return nil, resp.StatusCode, nil
	}
	if resp.StatusCode != http.StatusOK {
		return nil, resp.StatusCode, fmt.Errorf("course service returned status %d", resp.StatusCode)
	}

	var result course
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, resp.StatusCode, err
	}
	return &result, resp.StatusCode, nil
}

// GetCourseByCode resolves a course code (e.g. a prerequisite's code) to its
// full course row via Course Service's exact-match `?code=` filter. Returns
// (nil, nil) if no course has that code.
func (c *Clients) GetCourseByCode(code string) (*course, error) {
	url := fmt.Sprintf("%s/courses?code=%s", c.CourseServiceURL, code)
	resp, err := c.HTTP.Get(url)
	if err != nil {
		return nil, fmt.Errorf("course service unreachable: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("course service returned status %d", resp.StatusCode)
	}

	var results []course
	if err := json.NewDecoder(resp.Body).Decode(&results); err != nil {
		return nil, err
	}
	if len(results) == 0 {
		return nil, nil
	}
	return &results[0], nil
}

// EnrollInCourse tells Course Service to atomically increment enrolled_count.
func (c *Clients) EnrollInCourse(courseID int64) (int, error) {
	url := fmt.Sprintf("%s/courses/%d/enroll", c.CourseServiceURL, courseID)
	req, err := http.NewRequest(http.MethodPost, url, nil)
	if err != nil {
		return 0, err
	}
	req.Header.Set("X-Internal-Secret", c.CourseServiceInternalSecret)
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return 0, fmt.Errorf("course service unreachable: %w", err)
	}
	defer resp.Body.Close()
	return resp.StatusCode, nil
}

// UnenrollFromCourse tells Course Service to decrement enrolled_count.
func (c *Clients) UnenrollFromCourse(courseID int64) (int, error) {
	url := fmt.Sprintf("%s/courses/%d/unenroll", c.CourseServiceURL, courseID)
	req, err := http.NewRequest(http.MethodPost, url, nil)
	if err != nil {
		return 0, err
	}
	req.Header.Set("X-Internal-Secret", c.CourseServiceInternalSecret)
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return 0, fmt.Errorf("course service unreachable: %w", err)
	}
	defer resp.Body.Close()
	return resp.StatusCode, nil
}

// NotifyRegistration fires a best-effort notification; failure here should not fail the registration.
func (c *Clients) NotifyRegistration(userID, courseID int64) error {
	payload := map[string]interface{}{
		"user_id":   userID,
		"course_id": courseID,
		"type":      "course_registration",
	}
	body, _ := json.Marshal(payload)
	req, err := http.NewRequest(http.MethodPost, c.NotificationServiceURL+"/notify", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := c.HTTP.Do(req)
	if err != nil {
		return fmt.Errorf("notification service unreachable: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 300 {
		return fmt.Errorf("notification service returned status %d", resp.StatusCode)
	}
	return nil
}
