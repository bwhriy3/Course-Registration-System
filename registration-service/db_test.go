package main

import (
	"database/sql"
	"path/filepath"
	"testing"
)

func newTestDB(t *testing.T) *sql.DB {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "registration_test.db")
	db, err := InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB failed: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

func TestRegistrationLifecycle(t *testing.T) {
	db := newTestDB(t)

	exists, err := RegistrationExists(db, 1, 100)
	if err != nil {
		t.Fatalf("RegistrationExists error: %v", err)
	}
	if exists {
		t.Fatalf("expected no registration to exist yet")
	}

	reg, err := InsertRegistration(db, 1, 100, "confirmed")
	if err != nil {
		t.Fatalf("InsertRegistration error: %v", err)
	}
	if reg.UserID != 1 || reg.CourseID != 100 {
		t.Fatalf("unexpected registration: %+v", reg)
	}

	exists, err = RegistrationExists(db, 1, 100)
	if err != nil {
		t.Fatalf("RegistrationExists error: %v", err)
	}
	if !exists {
		t.Fatalf("expected registration to exist after insert")
	}

	count, err := CountRegistrationsForUser(db, 1)
	if err != nil {
		t.Fatalf("CountRegistrationsForUser error: %v", err)
	}
	if count != 1 {
		t.Fatalf("expected count 1, got %d", count)
	}

	regs, err := ListRegistrationsForUser(db, 1)
	if err != nil {
		t.Fatalf("ListRegistrationsForUser error: %v", err)
	}
	if len(regs) != 1 {
		t.Fatalf("expected 1 registration, got %d", len(regs))
	}

	deleted, err := DeleteRegistration(db, 1, 100)
	if err != nil {
		t.Fatalf("DeleteRegistration error: %v", err)
	}
	if !deleted {
		t.Fatalf("expected deletion to report true")
	}

	deleted, err = DeleteRegistration(db, 1, 100)
	if err != nil {
		t.Fatalf("DeleteRegistration error: %v", err)
	}
	if deleted {
		t.Fatalf("expected second delete of the same row to report false")
	}
}

func TestInsertRegistrationRejectsDuplicate(t *testing.T) {
	db := newTestDB(t)

	if _, err := InsertRegistration(db, 1, 100, "confirmed"); err != nil {
		t.Fatalf("first insert failed: %v", err)
	}
	if _, err := InsertRegistration(db, 1, 100, "confirmed"); err == nil {
		t.Fatalf("expected duplicate (user_id, course_id) insert to fail the UNIQUE constraint")
	}
}

func TestRegistrationLockLifecycle(t *testing.T) {
	db := newTestDB(t)
	const userID = int64(42)

	// Before any confirmation, status is "none" and nothing is locked.
	status, err := GetRegistrationStatus(db, userID)
	if err != nil {
		t.Fatalf("GetRegistrationStatus error: %v", err)
	}
	if status != "none" {
		t.Fatalf("expected status 'none', got %q", status)
	}
	locked, err := IsRegistrationLocked(db, userID)
	if err != nil {
		t.Fatalf("IsRegistrationLocked error: %v", err)
	}
	if locked {
		t.Fatalf("expected unconfirmed selection to not be locked")
	}

	// Confirming locks the selection in "pending" state.
	if err := LockRegistration(db, userID); err != nil {
		t.Fatalf("LockRegistration error: %v", err)
	}
	status, err = GetRegistrationStatus(db, userID)
	if err != nil {
		t.Fatalf("GetRegistrationStatus error: %v", err)
	}
	if status != LockStatusPending {
		t.Fatalf("expected status 'pending', got %q", status)
	}
	locked, err = IsRegistrationLocked(db, userID)
	if err != nil {
		t.Fatalf("IsRegistrationLocked error: %v", err)
	}
	if !locked {
		t.Fatalf("expected pending selection to be locked")
	}

	// Rejecting a pending selection unlocks it.
	applied, err := DecideRegistration(db, userID, false)
	if err != nil {
		t.Fatalf("DecideRegistration error: %v", err)
	}
	if !applied {
		t.Fatalf("expected reject decision to apply to a pending selection")
	}
	status, err = GetRegistrationStatus(db, userID)
	if err != nil {
		t.Fatalf("GetRegistrationStatus error: %v", err)
	}
	if status != LockStatusRejected {
		t.Fatalf("expected status 'rejected', got %q", status)
	}
	locked, err = IsRegistrationLocked(db, userID)
	if err != nil {
		t.Fatalf("IsRegistrationLocked error: %v", err)
	}
	if locked {
		t.Fatalf("expected rejected selection to be unlocked so the student can resubmit")
	}

	// A second decision on an already-decided (non-pending) selection is a no-op.
	applied, err = DecideRegistration(db, userID, true)
	if err != nil {
		t.Fatalf("DecideRegistration error: %v", err)
	}
	if applied {
		t.Fatalf("expected deciding an already-rejected selection to not apply")
	}

	// Re-confirming after a rejection resets status back to "pending".
	if err := LockRegistration(db, userID); err != nil {
		t.Fatalf("LockRegistration (re-confirm) error: %v", err)
	}
	status, err = GetRegistrationStatus(db, userID)
	if err != nil {
		t.Fatalf("GetRegistrationStatus error: %v", err)
	}
	if status != LockStatusPending {
		t.Fatalf("expected status 'pending' after re-confirm, got %q", status)
	}

	// Approving a pending selection keeps it locked.
	applied, err = DecideRegistration(db, userID, true)
	if err != nil {
		t.Fatalf("DecideRegistration error: %v", err)
	}
	if !applied {
		t.Fatalf("expected approve decision to apply to a pending selection")
	}
	status, err = GetRegistrationStatus(db, userID)
	if err != nil {
		t.Fatalf("GetRegistrationStatus error: %v", err)
	}
	if status != LockStatusApproved {
		t.Fatalf("expected status 'approved', got %q", status)
	}
	locked, err = IsRegistrationLocked(db, userID)
	if err != nil {
		t.Fatalf("IsRegistrationLocked error: %v", err)
	}
	if !locked {
		t.Fatalf("expected approved selection to remain locked")
	}
}
