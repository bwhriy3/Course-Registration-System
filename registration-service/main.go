package main

import (
	"net/http"
	"time"
)

func withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// statusRecorder wraps http.ResponseWriter to capture the status code, which
// the standard library doesn't otherwise expose after WriteHeader is called —
// needed so the timing middleware below can log it alongside latency.
type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(status int) {
	r.status = status
	r.ResponseWriter.WriteHeader(status)
}

// withTiming logs "METHOD path -> status Nms" for every request, so latency
// can be grepped/aggregated for measurement (see docs/measurements.md).
func withTiming(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)
		logger.Printf("%s %s -> %d %.1fms", r.Method, r.URL.Path, rec.status, float64(time.Since(start).Microseconds())/1000)
	})
}

func main() {
	cfg := LoadConfig()

	db, err := InitDB(cfg.DBPath)
	if err != nil {
		logger.Fatalf("failed to init db: %v", err)
	}
	defer db.Close()

	server := &Server{
		DB:      db,
		Clients: NewClients(cfg),
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/health", server.HealthHandler)
	mux.HandleFunc("/register-course", server.RegisterCourseHandler)
	mux.HandleFunc("/unregister-course", server.UnregisterCourseHandler)
	mux.HandleFunc("/confirm-registration", server.ConfirmRegistrationHandler)
	mux.HandleFunc("/registration-lock", server.RegistrationLockStatusHandler)
	mux.HandleFunc("/my-registrations", server.MyRegistrationsHandler)
	mux.HandleFunc("/registrations", server.StudentRegistrationsHandler)
	mux.HandleFunc("/advisor/approve-registration", server.AdvisorApproveRegistrationHandler)
	mux.HandleFunc("/advisor/reject-registration", server.AdvisorRejectRegistrationHandler)
	mux.HandleFunc("/advisor/reopen-registration", server.AdvisorReopenRegistrationHandler)
	mux.HandleFunc("/advisor/add-registration", server.AdvisorAddRegistrationHandler)
	mux.HandleFunc("/advisor/remove-registration", server.AdvisorRemoveRegistrationHandler)

	logger.Printf("Registration service listening on port %s", cfg.Port)
	if err := http.ListenAndServe(":"+cfg.Port, withTiming(withCORS(mux))); err != nil {
		logger.Fatalf("server error: %v", err)
	}
}
