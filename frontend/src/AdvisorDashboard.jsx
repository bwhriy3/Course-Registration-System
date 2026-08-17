import { useEffect, useState } from "react";
import {
  fetchAdvisorStudents,
  fetchStudentRegistrations,
  fetchCourses,
  fetchStudentRegistrationStatus,
  advisorApproveRegistration,
  advisorRejectRegistration,
  advisorReopenRegistration,
  advisorAddRegistration,
  advisorRemoveRegistration,
} from "./api";
// Pending selections need advisor action, so they float to the top; a rejected
// selection is next-most actionable (the student may resubmit soon), then
// students with nothing confirmed yet, then already-approved ones.
const STATUS_SORT_RANK = { pending: 0, rejected: 1, none: 2, approved: 3 };

function statusLabelFor(status, t) {
  return {
    none: t.statusNone,
    pending: t.statusPending,
    approved: t.statusApproved,
    rejected: t.statusRejected,
  }[status];
}

// Course descriptions are English-only; only the name is translated, and
// only when a Turkish value was actually seeded (see App.jsx's courseName).
function courseName(course, lang) {
  return lang === "tr" && course.name_tr ? course.name_tr : course.name;
}

export default function AdvisorDashboard({ token, t, lang }) {
  const [students, setStudents] = useState([]);
  const [studentStatuses, setStudentStatuses] = useState({});
  const [courseMap, setCourseMap] = useState({});
  const [selectedStudent, setSelectedStudent] = useState(null);
  const [studentCourses, setStudentCourses] = useState([]);
  const [studentStatus, setStudentStatus] = useState("none");
  const [loadingCourses, setLoadingCourses] = useState(false);
  const [loadingStatuses, setLoadingStatuses] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const [error, setError] = useState("");
  const [editingCourses, setEditingCourses] = useState(false);
  const [courseToAdd, setCourseToAdd] = useState("");

  useEffect(() => {
    fetchAdvisorStudents(token)
      .then(async (list) => {
        setStudents(list);
        setLoadingStatuses(true);
        try {
          const entries = await Promise.all(
            list.map(async (s) => {
              try {
                const resp = await fetchStudentRegistrationStatus(token, s.id);
                return [s.id, resp.status || "none"];
              } catch {
                return [s.id, "none"];
              }
            })
          );
          setStudentStatuses(Object.fromEntries(entries));
        } finally {
          setLoadingStatuses(false);
        }
      })
      .catch((err) => setError(err.message));
    fetchCourses()
      .then((all) => {
        const map = {};
        all.forEach((c) => {
          map[c.id] = c;
        });
        setCourseMap(map);
      })
      .catch(() => {});
  }, [token]);

  const sortedStudents = [...students].sort(
    (a, b) => (STATUS_SORT_RANK[studentStatuses[a.id]] ?? 2) - (STATUS_SORT_RANK[studentStatuses[b.id]] ?? 2)
  );

  async function loadStudentData(student) {
    setLoadingCourses(true);
    setError("");
    try {
      const [regs, statusResp] = await Promise.all([
        fetchStudentRegistrations(token, student.id),
        fetchStudentRegistrationStatus(token, student.id),
      ]);
      setStudentCourses(regs);
      setStudentStatus(statusResp.status || "none");
    } catch (err) {
      setError(err.message);
    } finally {
      setLoadingCourses(false);
    }
  }

  function handleSelectStudent(student) {
    setSelectedStudent(student);
    loadStudentData(student);
  }

  async function handleDecision(approve) {
    setError("");
    setDeciding(true);
    try {
      const resp = approve
        ? await advisorApproveRegistration(token, selectedStudent.id)
        : await advisorRejectRegistration(token, selectedStudent.id);
      setStudentStatus(resp.status);
      setStudentStatuses((prev) => ({ ...prev, [selectedStudent.id]: resp.status }));
    } catch (err) {
      setError(t.advisorActionError);
    } finally {
      setDeciding(false);
    }
  }

  async function handleAddCourse() {
    if (!courseToAdd) return;
    setError("");
    setEditingCourses(true);
    try {
      await advisorAddRegistration(token, selectedStudent.id, Number(courseToAdd));
      setCourseToAdd("");
      await loadStudentData(selectedStudent);
    } catch (err) {
      setError(err.message || t.advisorActionError);
    } finally {
      setEditingCourses(false);
    }
  }

  async function handleRemoveCourse(courseId) {
    setError("");
    setEditingCourses(true);
    try {
      await advisorRemoveRegistration(token, selectedStudent.id, courseId);
      await loadStudentData(selectedStudent);
    } catch (err) {
      setError(err.message || t.advisorActionError);
    } finally {
      setEditingCourses(false);
    }
  }

  async function handleReopen() {
    if (!window.confirm(t.reopenSelectionConfirm)) return;
    setError("");
    setDeciding(true);
    try {
      const resp = await advisorReopenRegistration(token, selectedStudent.id);
      setStudentStatus(resp.status);
      setStudentStatuses((prev) => ({ ...prev, [selectedStudent.id]: resp.status }));
    } catch (err) {
      setError(t.advisorActionError);
    } finally {
      setDeciding(false);
    }
  }

  const statusLabel = statusLabelFor(studentStatus, t);

  return (
    <div className="dashboard">
      <h1 className="section-title">{t.myStudents}</h1>
      {error && <div className="banner" role="status" aria-live="polite">{error}</div>}
      {students.length === 0 ? (
        <p className="empty-state">{t.noStudents}</p>
      ) : (
        <div className="advisor-layout">
          <ul className="advisor-student-list">
            {sortedStudents.map((s) => {
              const status = studentStatuses[s.id] || "none";
              return (
                <li
                  key={s.id}
                  className={
                    selectedStudent?.id === s.id
                      ? "advisor-student-item active"
                      : "advisor-student-item"
                  }
                  role="button"
                  tabIndex={0}
                  onClick={() => handleSelectStudent(s)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      handleSelectStudent(s);
                    }
                  }}
                >
                  <span>{s.email}</span>
                  {!loadingStatuses && (
                    <span className={`status-dot status-dot-${status}`} title={statusLabelFor(status, t)} />
                  )}
                </li>
              );
            })}
          </ul>
          <div className="advisor-detail">
            {!selectedStudent ? (
              <p className="empty-state">{t.noStudents}</p>
            ) : (
              <>
                <h2 className="advisor-detail-title">
                  {selectedStudent.email} — {t.studentSelectedCourses}
                </h2>
                {loadingCourses ? (
                  <p className="empty-state">{t.loading}</p>
                ) : (
                  <>
                    <p className={`status-badge status-${studentStatus}`}>{statusLabel}</p>

                    {studentCourses.length === 0 ? (
                      <p className="empty-state">{t.noSelectionYet}</p>
                    ) : (
                      <ul className="sidebar-list">
                        {studentCourses.map((r) => {
                          const course = courseMap[r.course_id];
                          return (
                            <li key={r.id} className="sidebar-item advisor-course-row">
                              <span>
                                {course ? courseName(course, lang) : `Course #${r.course_id}`}
                                {course && (
                                  <span
                                    className={
                                      course.is_elective
                                        ? "course-dept-tag advisor-course-tag tag-elective"
                                        : "course-dept-tag advisor-course-tag tag-mandatory"
                                    }
                                  >
                                    {course.is_elective ? t.electiveCourse : t.mandatoryCourse}
                                  </span>
                                )}
                              </span>
                              {studentStatus === "pending" && (
                                <button
                                  className="btn-icon-remove"
                                  disabled={editingCourses}
                                  onClick={() => handleRemoveCourse(r.course_id)}
                                  aria-label={t.removeCourse}
                                  title={t.removeCourse}
                                >
                                  ×
                                </button>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}

                    {studentStatus === "pending" && (
                      <div className="advisor-edit-courses">
                        <span className="field-label">{t.addCourseToStudent}</span>
                        <div className="advisor-add-course-row">
                          <select
                            value={courseToAdd}
                            onChange={(e) => setCourseToAdd(e.target.value)}
                            disabled={editingCourses}
                          >
                            <option value="">{t.selectCourseToAdd}</option>
                            {Object.values(courseMap)
                              .filter((c) => !studentCourses.some((r) => r.course_id === c.id))
                              .map((c) => (
                                <option key={c.id} value={c.id}>
                                  {courseName(c, lang)}
                                </option>
                              ))}
                          </select>
                          <button
                            className="btn-circle-add"
                            disabled={editingCourses || !courseToAdd}
                            onClick={handleAddCourse}
                            aria-label={t.addCourseButton}
                            title={t.addCourseButton}
                          >
                            +
                          </button>
                        </div>
                      </div>
                    )}

                    {studentStatus === "pending" && (
                      <div className="advisor-decision-actions">
                        <button
                          className="btn btn-primary"
                          disabled={deciding}
                          onClick={() => handleDecision(true)}
                        >
                          {deciding ? t.loading : t.approveSelection}
                        </button>
                        <button
                          className="btn btn-outline"
                          disabled={deciding}
                          onClick={() => handleDecision(false)}
                        >
                          {deciding ? t.loading : t.rejectSelection}
                        </button>
                      </div>
                    )}
                    {studentStatus === "none" && studentCourses.length === 0 && (
                      <p className="empty-state">{t.studentNotConfirmedYet}</p>
                    )}
                    {studentStatus === "approved" && (
                      <div className="advisor-decision-actions">
                        <button className="btn btn-outline" disabled={deciding} onClick={handleReopen}>
                          {deciding ? t.loading : t.reopenSelection}
                        </button>
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
