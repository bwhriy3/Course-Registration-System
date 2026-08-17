import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AdvisorDashboard from "./AdvisorDashboard";
import { translations } from "./i18n";
import * as api from "./api";

vi.mock("./api");

const t = translations.tr;

const STUDENTS = [
  { id: 1, email: "ali.kaya@final.edu.tr", faculty: "Faculty of Engineering", department: "Software Engineering" },
  { id: 2, email: "veli.can@final.edu.tr", faculty: "Faculty of Engineering", department: "Software Engineering" },
];

const COURSES = [
  { id: 100, name: "MATH121 - Calculus-I", is_elective: 0 },
  { id: 101, name: "SFWE434 - Cryptography", is_elective: 1 },
];

function setupApiMocks({ statuses = {}, registrations = {} } = {}) {
  api.fetchAdvisorStudents.mockResolvedValue(STUDENTS);
  api.fetchCourses.mockResolvedValue(COURSES);
  api.fetchStudentRegistrationStatus.mockImplementation(async (_token, userId) => ({
    status: statuses[userId] || "none",
  }));
  api.fetchStudentRegistrations.mockImplementation(async (_token, userId) => registrations[userId] || []);
}

describe("AdvisorDashboard", () => {
  let user;

  beforeEach(() => {
    user = userEvent.setup();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows a status dot for each student once statuses have loaded", async () => {
    setupApiMocks({ statuses: { 1: "pending", 2: "approved" } });
    render(<AdvisorDashboard token="advisor-tok" t={t} />);

    const item = await screen.findByText("ali.kaya@final.edu.tr");
    const row = item.closest("li");
    expect(row.querySelector(".status-dot-pending")).toBeInTheDocument();
  });

  it("sorts pending students above approved ones", async () => {
    // veli.can (approved) is returned first by the API, but ali.kaya (pending)
    // must still render first because pending selections need action.
    api.fetchAdvisorStudents.mockResolvedValue([STUDENTS[1], STUDENTS[0]]);
    api.fetchCourses.mockResolvedValue(COURSES);
    api.fetchStudentRegistrationStatus.mockImplementation(async (_token, userId) => ({
      status: userId === 1 ? "pending" : "approved",
    }));
    api.fetchStudentRegistrations.mockResolvedValue([]);

    render(<AdvisorDashboard token="advisor-tok" t={t} />);

    const items = await screen.findAllByRole("button", { name: /@final\.edu\.tr/ });
    expect(within(items[0]).getByText("ali.kaya@final.edu.tr")).toBeInTheDocument();
    expect(within(items[1]).getByText("veli.can@final.edu.tr")).toBeInTheDocument();
  });

  it("shows approve/reject actions only when the selected student's selection is pending", async () => {
    setupApiMocks({
      statuses: { 1: "pending" },
      registrations: { 1: [{ id: 1, course_id: 100 }] },
    });
    render(<AdvisorDashboard token="advisor-tok" t={t} />);

    await user.click(await screen.findByText("ali.kaya@final.edu.tr"));

    expect(await screen.findByText("MATH121 - Calculus-I")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Onayla" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reddet" })).toBeInTheDocument();
  });

  it("hides the decide buttons and shows a placeholder when nothing has been confirmed yet", async () => {
    setupApiMocks({ statuses: { 2: "none" }, registrations: { 2: [] } });
    render(<AdvisorDashboard token="advisor-tok" t={t} />);

    await user.click(await screen.findByText("veli.can@final.edu.tr"));

    expect(await screen.findByText("Öğrenci henüz ders seçimini onaya göndermedi.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Onayla" })).not.toBeInTheDocument();
  });

  it("approves a student's pending selection and updates the status badge", async () => {
    setupApiMocks({
      statuses: { 1: "pending" },
      registrations: { 1: [{ id: 1, course_id: 100 }] },
    });
    api.advisorApproveRegistration.mockResolvedValueOnce({ status: "approved" });

    render(<AdvisorDashboard token="advisor-tok" t={t} />);
    await user.click(await screen.findByText("ali.kaya@final.edu.tr"));
    await user.click(await screen.findByRole("button", { name: "Onayla" }));

    expect(api.advisorApproveRegistration).toHaveBeenCalledWith("advisor-tok", 1);
    expect(await screen.findByText("Danışman Onayladı")).toBeInTheDocument();
    // Once approved, the decide buttons should disappear.
    expect(screen.queryByRole("button", { name: "Onayla" })).not.toBeInTheDocument();
  });

  it("rejects a student's pending selection", async () => {
    setupApiMocks({
      statuses: { 1: "pending" },
      registrations: { 1: [{ id: 1, course_id: 100 }] },
    });
    api.advisorRejectRegistration.mockResolvedValueOnce({ status: "rejected" });

    render(<AdvisorDashboard token="advisor-tok" t={t} />);
    await user.click(await screen.findByText("ali.kaya@final.edu.tr"));
    await user.click(await screen.findByRole("button", { name: "Reddet" }));

    expect(api.advisorRejectRegistration).toHaveBeenCalledWith("advisor-tok", 1);
    expect(await screen.findByText(/Danışman Reddetti/)).toBeInTheDocument();
  });

  it("offers to reopen an approved student's selection, and only that one", async () => {
    setupApiMocks({
      statuses: { 1: "approved", 2: "pending" },
      registrations: { 1: [{ id: 1, course_id: 100 }], 2: [{ id: 2, course_id: 100 }] },
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    api.advisorReopenRegistration.mockResolvedValueOnce({ status: "none" });

    render(<AdvisorDashboard token="advisor-tok" t={t} />);

    await user.click(await screen.findByText("ali.kaya@final.edu.tr"));
    expect(screen.getByRole("button", { name: "Yeni Dönem Aç" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Onayla" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Yeni Dönem Aç" }));

    expect(api.advisorReopenRegistration).toHaveBeenCalledWith("advisor-tok", 1);
    // The student's prior course list is still there after reopening, so the
    // "hasn't submitted anything yet" message shouldn't appear — only the
    // course list itself.
    await waitFor(() => expect(screen.queryByRole("button", { name: "Yeni Dönem Aç" })).not.toBeInTheDocument());
    expect(screen.queryByText("Öğrenci henüz ders seçimini onaya göndermedi.")).not.toBeInTheDocument();

    // Switching to the pending student shouldn't show the reopen button.
    await user.click(screen.getByText("veli.can@final.edu.tr"));
    expect(screen.queryByRole("button", { name: "Yeni Dönem Aç" })).not.toBeInTheDocument();
  });

  it("shows the empty state when the advisor has no assigned students", async () => {
    api.fetchAdvisorStudents.mockResolvedValue([]);
    api.fetchCourses.mockResolvedValue([]);

    render(<AdvisorDashboard token="advisor-tok" t={t} />);

    expect(await screen.findByText("Henüz atanmış öğrenci yok.")).toBeInTheDocument();
  });
});
