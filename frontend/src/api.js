const AUTH_URL = import.meta.env.VITE_AUTH_SERVICE_URL || "http://localhost:8001";
const COURSE_URL = import.meta.env.VITE_COURSE_SERVICE_URL || "http://localhost:8002";
const REGISTRATION_URL = import.meta.env.VITE_REGISTRATION_SERVICE_URL || "http://localhost:8003";

async function handle(res) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || `Request failed with status ${res.status}`);
  }
  return data;
}

export async function login(email, password) {
  const res = await fetch(`${AUTH_URL}/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  return handle(res);
}

export async function fetchCourses(department) {
  const url = department
    ? `${COURSE_URL}/courses?department=${encodeURIComponent(department)}`
    : `${COURSE_URL}/courses`;
  const res = await fetch(url);
  return handle(res);
}

export async function setDepartment(token, faculty, department) {
  const res = await fetch(`${AUTH_URL}/me/department`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ faculty, department }),
  });
  return handle(res);
}

export async function registerForCourse(token, courseId) {
  const res = await fetch(`${REGISTRATION_URL}/register-course`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ course_id: courseId }),
  });
  return handle(res);
}

export async function unregisterFromCourse(token, courseId) {
  const res = await fetch(`${REGISTRATION_URL}/unregister-course`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ course_id: courseId }),
  });
  return handle(res);
}

export async function fetchMyRegistrations(token) {
  const res = await fetch(`${REGISTRATION_URL}/my-registrations`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return handle(res);
}

export async function confirmRegistration(token) {
  const res = await fetch(`${REGISTRATION_URL}/confirm-registration`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  return handle(res);
}

export async function fetchRegistrationLock(token) {
  const res = await fetch(`${REGISTRATION_URL}/registration-lock`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return handle(res);
}

export async function fetchMyAdvisor(token) {
  const res = await fetch(`${AUTH_URL}/me/advisor`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return handle(res);
}

export async function fetchAdvisorStudents(token) {
  const res = await fetch(`${AUTH_URL}/advisor/students`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return handle(res);
}

export async function fetchStudentRegistrations(token, userId) {
  const res = await fetch(`${REGISTRATION_URL}/registrations?user_id=${userId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return handle(res);
}

export async function fetchStudentRegistrationStatus(token, userId) {
  const res = await fetch(`${REGISTRATION_URL}/registration-lock?user_id=${userId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return handle(res);
}

export async function advisorApproveRegistration(token, userId) {
  const res = await fetch(`${REGISTRATION_URL}/advisor/approve-registration`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ user_id: userId }),
  });
  return handle(res);
}

export async function advisorRejectRegistration(token, userId) {
  const res = await fetch(`${REGISTRATION_URL}/advisor/reject-registration`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ user_id: userId }),
  });
  return handle(res);
}

export async function advisorReopenRegistration(token, userId) {
  const res = await fetch(`${REGISTRATION_URL}/advisor/reopen-registration`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ user_id: userId }),
  });
  return handle(res);
}

// Only valid while the student's selection is "pending" (see architecture-document.md
// decision #17 and the AdvisorAddRegistrationHandler comment in registration-service).
export async function advisorAddRegistration(token, userId, courseId) {
  const res = await fetch(`${REGISTRATION_URL}/advisor/add-registration`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ user_id: userId, course_id: courseId }),
  });
  return handle(res);
}

export async function advisorRemoveRegistration(token, userId, courseId) {
  const res = await fetch(`${REGISTRATION_URL}/advisor/remove-registration`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ user_id: userId, course_id: courseId }),
  });
  return handle(res);
}
