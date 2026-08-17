package main

import (
	"database/sql"
	"strings"

	_ "modernc.org/sqlite"
)

func InitDB(path string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}

	// Go's database/sql pool opens multiple concurrent connections to the same
	// SQLite file by default; SQLite allows only one writer at a time, so under
	// concurrent register/unregister traffic those connections collided
	// instantly with "database is locked" (SQLITE_BUSY) — measured at a 25%+
	// error rate under a 15-VU k6 load test before this fix (see
	// docs/measurements.md).
	//
	// WAL journal mode is persisted in the database file itself, so it applies
	// to every connection once set. busy_timeout is NOT persisted — it's a
	// per-connection setting — so setting it via a single db.Exec only
	// protected whichever one connection happened to run it; every other
	// pooled connection still defaulted to busy_timeout=0 and failed instantly.
	// Pinning the pool to a single connection (SetMaxOpenConns(1)) is the
	// standard fix for this class of problem: SQLite only supports one writer
	// at a time anyway, so there is no correctness cost to serializing all
	// access through one connection, and it guarantees the busy_timeout below
	// actually applies to every query.
	if _, err := db.Exec("PRAGMA journal_mode=WAL;"); err != nil {
		return nil, err
	}
	if _, err := db.Exec("PRAGMA busy_timeout=5000;"); err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)

	schema := `
	CREATE TABLE IF NOT EXISTS registrations (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		user_id INTEGER NOT NULL,
		course_id INTEGER NOT NULL,
		status TEXT NOT NULL DEFAULT 'confirmed',
		created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
		UNIQUE(user_id, course_id)
	);
	CREATE TABLE IF NOT EXISTS registration_locks (
		user_id INTEGER PRIMARY KEY,
		status TEXT NOT NULL DEFAULT 'pending',
		locked_at DATETIME DEFAULT CURRENT_TIMESTAMP,
		decided_at DATETIME
	);
	`
	if _, err := db.Exec(schema); err != nil {
		return nil, err
	}

	// Older databases created before the advisor approve/reject flow only have
	// (user_id, locked_at); add the columns needed for status tracking.
	cols, err := db.Query("PRAGMA table_info(registration_locks)")
	if err != nil {
		return nil, err
	}
	hasStatus := false
	hasDecidedAt := false
	for cols.Next() {
		var cid int
		var name, ctype string
		var notnull, pk int
		var dflt interface{}
		if err := cols.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err != nil {
			cols.Close()
			return nil, err
		}
		if name == "status" {
			hasStatus = true
		}
		if name == "decided_at" {
			hasDecidedAt = true
		}
	}
	cols.Close()
	if !hasStatus {
		if _, err := db.Exec("ALTER TABLE registration_locks ADD COLUMN status TEXT NOT NULL DEFAULT 'pending'"); err != nil {
			return nil, err
		}
	}
	if !hasDecidedAt {
		if _, err := db.Exec("ALTER TABLE registration_locks ADD COLUMN decided_at DATETIME"); err != nil {
			return nil, err
		}
	}

	return db, nil
}

// Registration statuses for the advisor approve/reject flow.
const (
	LockStatusPending  = "pending"
	LockStatusApproved = "approved"
	LockStatusRejected = "rejected"
)

type Registration struct {
	ID        int64  `json:"id"`
	UserID    int64  `json:"user_id"`
	CourseID  int64  `json:"course_id"`
	Status    string `json:"status"`
	CreatedAt string `json:"created_at"`
}

func RegistrationExists(db *sql.DB, userID, courseID int64) (bool, error) {
	var count int
	err := db.QueryRow(
		"SELECT COUNT(*) FROM registrations WHERE user_id = ? AND course_id = ?",
		userID, courseID,
	).Scan(&count)
	if err != nil {
		return false, err
	}
	return count > 0, nil
}

func CountRegistrationsForUser(db *sql.DB, userID int64) (int, error) {
	var count int
	err := db.QueryRow(
		"SELECT COUNT(*) FROM registrations WHERE user_id = ?",
		userID,
	).Scan(&count)
	if err != nil {
		return 0, err
	}
	return count, nil
}

// IsUniqueConstraintError reports whether err came from the
// UNIQUE(user_id, course_id) constraint on `registrations`. This is the loser
// of a check-then-act race: two concurrent register-course requests for the
// same (user, course) can both pass the earlier RegistrationExists check
// before either INSERTs — measured under k6 load (see docs/measurements.md).
// The race can never produce a duplicate row (SQLite enforces the constraint
// atomically), but without this check its rejection surfaced as an
// unhandled 500 instead of the 409 a plain "you're already registered"
// deserves. Matching on the driver's error string is pragmatic rather than
// elegant — modernc.org/sqlite doesn't export a stable typed error for this in
// the version pinned here — but the message format ("UNIQUE constraint
// failed: ...") is SQLite's own C-level error text, not something an ORM or
// driver version is likely to reword.
func IsUniqueConstraintError(err error) bool {
	return err != nil && strings.Contains(err.Error(), "UNIQUE constraint failed")
}

func InsertRegistration(db *sql.DB, userID, courseID int64, status string) (*Registration, error) {
	res, err := db.Exec(
		"INSERT INTO registrations (user_id, course_id, status) VALUES (?, ?, ?)",
		userID, courseID, status,
	)
	if err != nil {
		return nil, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return nil, err
	}

	row := db.QueryRow("SELECT id, user_id, course_id, status, created_at FROM registrations WHERE id = ?", id)
	var reg Registration
	if err := row.Scan(&reg.ID, &reg.UserID, &reg.CourseID, &reg.Status, &reg.CreatedAt); err != nil {
		return nil, err
	}
	return &reg, nil
}

func ListRegistrationsForUser(db *sql.DB, userID int64) ([]Registration, error) {
	rows, err := db.Query(
		"SELECT id, user_id, course_id, status, created_at FROM registrations WHERE user_id = ? ORDER BY id",
		userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	regs := []Registration{}
	for rows.Next() {
		var reg Registration
		if err := rows.Scan(&reg.ID, &reg.UserID, &reg.CourseID, &reg.Status, &reg.CreatedAt); err != nil {
			return nil, err
		}
		regs = append(regs, reg)
	}
	return regs, rows.Err()
}

// IsRegistrationLocked reports whether the student has confirmed their course
// selection and it is awaiting or has received advisor approval, which freezes
// self-register/self-unregister. A rejected selection is NOT locked — the
// student can edit and resubmit it.
func IsRegistrationLocked(db *sql.DB, userID int64) (bool, error) {
	status, err := GetRegistrationStatus(db, userID)
	if err != nil {
		return false, err
	}
	return status == LockStatusPending || status == LockStatusApproved, nil
}

// GetRegistrationStatus returns "none" if the student has never confirmed a
// selection, otherwise "pending", "approved", or "rejected".
func GetRegistrationStatus(db *sql.DB, userID int64) (string, error) {
	var status string
	err := db.QueryRow("SELECT status FROM registration_locks WHERE user_id = ?", userID).Scan(&status)
	if err == sql.ErrNoRows {
		return "none", nil
	}
	if err != nil {
		return "", err
	}
	return status, nil
}

// LockRegistration confirms (or re-confirms after a rejection) the student's
// current course selection, putting it in "pending" state for advisor review.
func LockRegistration(db *sql.DB, userID int64) error {
	_, err := db.Exec(`
		INSERT INTO registration_locks (user_id, status, locked_at, decided_at)
		VALUES (?, ?, CURRENT_TIMESTAMP, NULL)
		ON CONFLICT(user_id) DO UPDATE SET status = excluded.status, locked_at = CURRENT_TIMESTAMP, decided_at = NULL
	`, userID, LockStatusPending)
	return err
}

// DecideRegistration lets an advisor approve or reject a pending selection.
// It only applies when the current status is "pending", so an advisor can't
// re-decide something the student hasn't (re-)submitted.
func DecideRegistration(db *sql.DB, userID int64, approve bool) (bool, error) {
	status := LockStatusRejected
	if approve {
		status = LockStatusApproved
	}
	res, err := db.Exec(
		"UPDATE registration_locks SET status = ?, decided_at = CURRENT_TIMESTAMP WHERE user_id = ? AND status = ?",
		status, userID, LockStatusPending,
	)
	if err != nil {
		return false, err
	}
	rows, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	return rows > 0, nil
}

// ReopenRegistration lets an advisor start a new registration term for a
// student whose selection was previously approved: it clears the lock
// entirely (back to "none"), so the student can edit their existing course
// list and confirm again. It deliberately does NOT touch the `registrations`
// rows themselves — the student's prior enrollments carry over as a starting
// point rather than being wiped, and they self-service unregister/register
// from there like normal, bounded by the same max-18 cap. Only applies to an
// "approved" lock; there's nothing useful to "reopen" for pending/rejected/none.
func ReopenRegistration(db *sql.DB, userID int64) (bool, error) {
	res, err := db.Exec(
		"DELETE FROM registration_locks WHERE user_id = ? AND status = ?",
		userID, LockStatusApproved,
	)
	if err != nil {
		return false, err
	}
	rows, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	return rows > 0, nil
}

func DeleteRegistration(db *sql.DB, userID, courseID int64) (bool, error) {
	res, err := db.Exec(
		"DELETE FROM registrations WHERE user_id = ? AND course_id = ?",
		userID, courseID,
	)
	if err != nil {
		return false, err
	}
	rows, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	return rows > 0, nil
}
