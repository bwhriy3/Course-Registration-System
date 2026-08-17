import { useEffect, useState } from "react";
import {
  login,
  fetchCourses,
  registerForCourse,
  unregisterFromCourse,
  fetchMyRegistrations,
  setDepartment as setDepartmentApi,
  confirmRegistration,
  fetchRegistrationLock,
  fetchMyAdvisor,
} from "./api";
import { translations, DEPARTMENTS, FACULTIES, UNIVERSITY_COMMON } from "./i18n";
import logo from "./assets/logo.jpg";
import logo2 from "./assets/logo2.png";
import AdvisorDashboard from "./AdvisorDashboard";

const FINAL_EMAIL_PATTERN = /^[a-zA-Z]+\.[a-zA-Z]+@final\.edu\.tr$/;

// Course descriptions are English-only (see architecture-document.md); only
// the name is translated, and only when a Turkish value was actually seeded.
function courseName(course, lang) {
  return lang === "tr" && course.name_tr ? course.name_tr : course.name;
}

export default function App() {
  const [lang, setLang] = useState("tr");
  const t = translations[lang];

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [token, setToken] = useState(null);
  const [authError, setAuthError] = useState("");
  const [authLoading, setAuthLoading] = useState(false);

  const [role, setRole] = useState("student");
  const [faculty, setFaculty] = useState(null);
  const [department, setDepartmentState] = useState(null);
  const [selectedFaculty, setSelectedFaculty] = useState(null);
  const [deptSaving, setDeptSaving] = useState(false);

  const [courses, setCourses] = useState([]);
  const [myCourseIds, setMyCourseIds] = useState(new Set());
  const [myCourses, setMyCourses] = useState([]);
  const [message, setMessage] = useState("");
  const [enrollingId, setEnrollingId] = useState(null);
  const [coursesLoading, setCoursesLoading] = useState(false);
  const [selectionLocked, setSelectionLocked] = useState(false);
  const [activeCourseTab, setActiveCourseTab] = useState("year1");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectionStatus, setSelectionStatus] = useState("none");
  const [confirming, setConfirming] = useState(false);
  const [advisorEmail, setAdvisorEmail] = useState(null);

  const MAX_COURSES = 18;

  // Students only see courses that belong to their own department. Courses
  // shared across departments (e.g. Calculus, Physics) are tagged with every
  // department that requires them, so they still show up here.
  async function refreshCourses() {
    const [courseList, myRegs, lockStatus] = await Promise.all([
      fetchCourses(department),
      fetchMyRegistrations(token),
      fetchRegistrationLock(token),
    ]);
    const registeredIds = new Set(myRegs.map((r) => r.course_id));
    setCourses(courseList);
    setMyCourseIds(registeredIds);
    setMyCourses(courseList.filter((c) => registeredIds.has(c.id)));
    setSelectionLocked(Boolean(lockStatus.locked));
    setSelectionStatus(lockStatus.status || "none");
  }

  useEffect(() => {
    if (token && department && role === "student") {
      setCoursesLoading(true);
      refreshCourses()
        .catch((err) => setMessage(err.message))
        .finally(() => setCoursesLoading(false));
      fetchMyAdvisor(token)
        .then((info) => setAdvisorEmail(info.email))
        .catch(() => setAdvisorEmail(null));
    }
  }, [token, department, role]);

  // Clear any leftover banner whenever the visible screen changes.
  useEffect(() => {
    setMessage("");
  }, [token, department]);

  // Auto-dismiss the banner after a few seconds so it doesn't linger.
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(""), 4000);
    return () => clearTimeout(timer);
  }, [message]);

  async function handleSubmit(e) {
    e.preventDefault();
    setAuthError("");

    if (!FINAL_EMAIL_PATTERN.test(email)) {
      setAuthError(t.errorEmailFormat);
      return;
    }

    setAuthLoading(true);
    try {
      const data = await login(email, password);
      setToken(data.access_token);
      setRole(data.role || "student");
      setFaculty(data.faculty);
      setDepartmentState(data.department);
    } catch (err) {
      setAuthError(t.errorInvalidCredentials);
    } finally {
      setAuthLoading(false);
    }
  }

  function handleSelectFaculty(faculty) {
    if (!faculty.available) {
      setMessage(t.facultyNotAvailable);
      return;
    }
    setMessage("");
    setSelectedFaculty(faculty.value);
  }

  async function handleSelectDepartment(deptValue) {
    setDeptSaving(true);
    try {
      const updated = await setDepartmentApi(token, selectedFaculty, deptValue);
      setFaculty(updated.faculty);
      setDepartmentState(updated.department);
    } catch (err) {
      setMessage(t.genericError);
    } finally {
      setDeptSaving(false);
    }
  }

  async function handleCourseRegister(courseId, courseName) {
    setMessage("");
    setEnrollingId(courseId);
    try {
      await registerForCourse(token, courseId);
      setMessage(`${courseName} ${t.enrollSuccess}`);
      await refreshCourses();
    } catch (err) {
      let text = t.genericError;
      if (err.message === "already registered for this course") text = t.errorAlreadyRegistered;
      if (err.message === "maximum number of registered courses reached") text = t.maxCoursesReached;
      if (err.message === "registration is confirmed and locked, contact your advisor for changes") {
        text = t.registrationLocked;
      }
      if (err.message?.startsWith("prerequisite not met: requires ")) {
        text = `${t.prerequisiteNotMet} ${err.message.replace("prerequisite not met: requires ", "")}`;
      }
      setMessage(text);
    } finally {
      setEnrollingId(null);
    }
  }

  async function handleCourseUnregister(courseId, courseName) {
    setMessage("");
    setEnrollingId(courseId);
    try {
      await unregisterFromCourse(token, courseId);
      setMessage(`${courseName} ${t.unenrollSuccess}`);
      await refreshCourses();
    } catch (err) {
      let text = t.genericError;
      if (err.message === "registration is confirmed and locked, contact your advisor for changes") {
        text = t.registrationLocked;
      }
      setMessage(text);
    } finally {
      setEnrollingId(null);
    }
  }

  async function handleConfirmSelection() {
    if (!window.confirm(t.confirmSelectionConfirm)) return;
    setConfirming(true);
    setMessage("");
    try {
      await confirmRegistration(token);
      setSelectionLocked(true);
      setSelectionStatus("pending");
      setMessage(t.confirmSelectionSuccess);
    } catch (err) {
      setMessage(t.genericError);
    } finally {
      setConfirming(false);
    }
  }

  function handleLogout() {
    setToken(null);
    setRole("student");
    setFaculty(null);
    setDepartmentState(null);
    setSelectedFaculty(null);
    setCourses([]);
    setSelectionLocked(false);
    setEmail("");
    setPassword("");
    setMessage("");
  }

  const langToggle = (
    <div className="lang-toggle auth-lang-toggle">
      <button className={lang === "tr" ? "lang-btn active" : "lang-btn"} onClick={() => setLang("tr")}>
        TR
      </button>
      <button className={lang === "en" ? "lang-btn active" : "lang-btn"} onClick={() => setLang("en")}>
        EN
      </button>
    </div>
  );

  if (!token) {
    return (
      <div className="auth-shell">
        {langToggle}
        <div className="auth-page">
          <img src={logo2} alt="Final International University" className="auth-logo" />
          <p className="auth-subtitle">{t.registrationSystem}</p>
          <form className="auth-card" onSubmit={handleSubmit}>
            <label className="field">
              <span className="field-label">{t.email}</span>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t.email}
                required
              />
            </label>
            <label className="field">
              <span className="field-label">{t.password}</span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t.password}
                required
                minLength={4}
              />
            </label>
            {authError && <p className="auth-error">{authError}</p>}
            <button type="submit" className="btn btn-primary btn-block" disabled={authLoading}>
              {authLoading ? t.loading : t.login}
            </button>
          </form>
        </div>
      </div>
    );
  }

  if (!department) {
    if (!selectedFaculty) {
      return (
        <div className="auth-shell faculty-shell">
          {langToggle}
          <div className="faculty-page">
            <button
              className="faculty-tile faculty-tile-top faculty-tile-disabled"
              onClick={() => handleSelectFaculty(UNIVERSITY_COMMON)}
            >
              <span className="faculty-tile-inner">
                <img src={logo2} alt="" className="faculty-tile-logo" />
                {t.facUniversityCommon}
              </span>
            </button>
            <h2 className="select-title">{t.selectFaculty}</h2>
            <div className="faculty-honeycomb">
              {FACULTIES.map((row, i) => (
                <div className="faculty-row" key={i}>
                  {row.map((f) => (
                    <button
                      key={f.value}
                      className={f.available ? "faculty-tile" : "faculty-tile faculty-tile-disabled"}
                      onClick={() => handleSelectFaculty(f)}
                    >
                      <span className="faculty-tile-inner">{t[f.key]}</span>
                    </button>
                  ))}
                </div>
              ))}
            </div>
            {message && <p className="auth-error faculty-message">{message}</p>}
          </div>
        </div>
      );
    }

    return (
      <div className="auth-shell">
        {langToggle}
        <div className="auth-page">
          <img src={logo2} alt="Final International University" className="auth-logo" />
          <div className="auth-card">
            <h2 className="select-title">{t.selectDepartment}</h2>
            {DEPARTMENTS.map((d) => (
              <button
                key={d.value}
                className="btn btn-outline btn-block dept-option"
                disabled={deptSaving}
                onClick={() => handleSelectDepartment(d.value)}
              >
                {t[d.key]}
              </button>
            ))}
            {message && <p className="auth-error">{message}</p>}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <img src={logo} alt="Final University" className="brand-logo" />
          <div className="brand-text">
            <span className="brand-tagline">
              {DEPARTMENTS.find((d) => d.value === department) ? t[DEPARTMENTS.find((d) => d.value === department).key] : department}
            </span>
          </div>
        </div>
        <div className="topbar-actions">
          <div className="lang-toggle">
            <button
              className={lang === "tr" ? "lang-btn active" : "lang-btn"}
              onClick={() => setLang("tr")}
            >
              TR
            </button>
            <button
              className={lang === "en" ? "lang-btn active" : "lang-btn"}
              onClick={() => setLang("en")}
            >
              EN
            </button>
          </div>
          <button
            className="btn btn-outline"
            onClick={() => {
              setDepartmentState(null);
              setSelectedFaculty(null);
            }}
          >
            {t.changeDepartment}
          </button>
          <button className="btn btn-outline" onClick={handleLogout}>
            {t.logout}
          </button>
        </div>
      </header>

      {role === "advisor" ? (
        <main className="main-content">
          <AdvisorDashboard token={token} t={t} lang={lang} />
        </main>
      ) : (
        <div className="body-layout">
          <aside className="sidebar">
            <h2 className="sidebar-title">{t.myCourses}</h2>
            <p className="sidebar-count">
              {myCourses.length}/{MAX_COURSES} {t.courseLimit}
            </p>
            {myCourses.length === 0 ? (
              <p className="empty-state sidebar-empty">{t.noRegisteredCourses}</p>
            ) : (
              <ul className="sidebar-list">
                {myCourses.map((c) => (
                  <li key={c.id} className="sidebar-item">
                    {courseName(c, lang)}
                  </li>
                ))}
              </ul>
            )}
            <div className="sidebar-footer">
              {(selectionStatus === "approved" || selectionStatus === "rejected") && (
                <div className={`status-circle status-circle-${selectionStatus}`}>
                  {selectionStatus === "approved" ? t.statusShortApproved : t.statusShortRejected}
                </div>
              )}
              {selectionStatus === "pending" && (
                <p className="status-badge status-pending">{t.statusPending}</p>
              )}
              {selectionLocked ? null : (
                <button
                  className="btn btn-primary btn-block"
                  disabled={confirming}
                  onClick={handleConfirmSelection}
                >
                  {confirming ? t.loading : t.confirmSelection}
                </button>
              )}
              {advisorEmail && (
                <a
                  className="advisor-contact-link"
                  href={`https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(advisorEmail)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <span className="advisor-contact-label">{t.contactAdvisor}</span>
                  <span className="advisor-contact-email">{advisorEmail}</span>
                </a>
              )}
            </div>
          </aside>

          <main className="main-content">
            <div className="dashboard">
              <h1 className="section-title">{t.courses}</h1>
              {message && (
                <div className="banner" role="status" aria-live="polite">
                  {message}
                </div>
              )}
              {coursesLoading ? (
                <p className="empty-state">{t.loading}</p>
              ) : courses.length === 0 ? (
                <p className="empty-state">{t.noCourses}</p>
              ) : (
                (() => {
                  const query = searchQuery.trim().toLowerCase();
                  const filteredCourses = query
                    ? courses.filter((c) => {
                        const haystack = `${c.code || ""} ${c.name} ${c.name_tr || ""} ${c.description || ""}`.toLowerCase();
                        return haystack.includes(query);
                      })
                    : courses;

                  const tabs = [
                    { key: "year1", label: t.year1, items: filteredCourses.filter((c) => c.year === 1) },
                    { key: "year2", label: t.year2, items: filteredCourses.filter((c) => c.year === 2) },
                    { key: "year3", label: t.year3, items: filteredCourses.filter((c) => c.year === 3) },
                    { key: "year4", label: t.year4, items: filteredCourses.filter((c) => c.year === 4) },
                    { key: "elective", label: t.electiveCourses, items: filteredCourses.filter((c) => !c.year) },
                  ].filter((tab) => tab.items.length > 0);

                  const currentTab = tabs.find((tab) => tab.key === activeCourseTab) || tabs[0];

                  return (
                    <>
                      <div className="course-search-wrap">
                        <span className="course-search-icon" aria-hidden="true">
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <circle cx="11" cy="11" r="7" />
                            <line x1="21" y1="21" x2="16.65" y2="16.65" />
                          </svg>
                        </span>
                        <input
                          type="search"
                          className="course-search"
                          placeholder={t.searchCoursesPlaceholder}
                          value={searchQuery}
                          onChange={(e) => setSearchQuery(e.target.value)}
                        />
                        {searchQuery && (
                          <button
                            type="button"
                            className="course-search-clear"
                            aria-label={t.clearSearch || "Clear"}
                            onClick={() => setSearchQuery("")}
                          >
                            ×
                          </button>
                        )}
                      </div>
                      {query && tabs.length === 0 && <p className="empty-state">{t.noCoursesMatchSearch}</p>}
                      {tabs.length > 0 && (
                        <>
                          <nav className="course-tab-bar">
                            {tabs.map((tab) => (
                              <button
                                key={tab.key}
                                className={
                                  currentTab.key === tab.key ? "course-tab active" : "course-tab"
                                }
                                onClick={() => setActiveCourseTab(tab.key)}
                              >
                                {tab.label}
                              </button>
                            ))}
                          </nav>
                          <div className="course-grid">
                            {currentTab.items.map((c) => {
                          const isEnrolled = myCourseIds.has(c.id);
                          const isFull = c.enrolled_count >= c.capacity;
                          const isBusy = enrollingId === c.id;
                          return (
                            <div className="course-card" key={c.id}>
                              <div className="course-card-header">
                                <h2>{courseName(c, lang)}</h2>
                              </div>
                              <span className={c.is_elective ? "course-dept-tag tag-elective" : "course-dept-tag tag-mandatory"}>
                                {c.is_elective ? t.electiveCourse : t.mandatoryCourse}
                              </span>
                              {c.prerequisite_code && (
                                <span className="course-dept-tag tag-prerequisite">
                                  <span className="prereq-icon" aria-hidden="true">⚠</span>
                                  {t.prerequisiteLabel}: {c.prerequisite_code}
                                </span>
                              )}
                              <p className="course-desc">{c.description}</p>
                              {isEnrolled ? (
                                <button
                                  className="btn btn-outline btn-block"
                                  disabled={isBusy || selectionLocked}
                                  onClick={() => handleCourseUnregister(c.id, courseName(c, lang))}
                                >
                                  {isBusy ? t.enrolling : t.unenroll}
                                </button>
                              ) : (
                                <button
                                  className="btn btn-primary btn-block"
                                  disabled={
                                    isFull || isBusy || selectionLocked || myCourseIds.size >= MAX_COURSES
                                  }
                                  onClick={() => handleCourseRegister(c.id, courseName(c, lang))}
                                >
                                  {isFull ? t.full : isBusy ? t.enrolling : t.enroll}
                                </button>
                              )}
                            </div>
                          );
                            })}
                          </div>
                        </>
                      )}
                    </>
                  );
                })()
              )}
            </div>
          </main>
        </div>
      )}
    </div>
  );
}
