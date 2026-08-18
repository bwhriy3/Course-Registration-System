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

func IsRegistrationLocked(db *sql.DB, userID int64) (bool, error) {
	status, err := GetRegistrationStatus(db, userID)
	if err != nil {
		return false, err
	}
	return status == LockStatusPending || status == LockStatusApproved, nil
}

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

func LockRegistration(db *sql.DB, userID int64) error {
	_, err := db.Exec(`
		INSERT INTO registration_locks (user_id, status, locked_at, decided_at)
		VALUES (?, ?, CURRENT_TIMESTAMP, NULL)
		ON CONFLICT(user_id) DO UPDATE SET status = excluded.status, locked_at = CURRENT_TIMESTAMP, decided_at = NULL
	`, userID, LockStatusPending)
	return err
}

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
