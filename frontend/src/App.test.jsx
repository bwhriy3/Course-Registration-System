import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import * as api from "./api";

vi.mock("./api");
// AdvisorDashboard has its own api calls and is covered by its own test file;
// stub it here so App tests only exercise App's own logic.
vi.mock("./AdvisorDashboard", () => ({
  default: ({ token }) => <div data-testid="advisor-dashboard-stub">advisor dashboard for {token}</div>,
}));

const COURSES = [
  { id: 1, name: "MATH121 - Calculus-I", description: "Calc.", department: "Software Engineering", year: 1, is_elective: 0, capacity: 30, enrolled_count: 0 },
  { id: 2, name: "CMPE215 - Algorithms", description: "DS/Algo.", department: "Software Engineering", year: 2, is_elective: 0, capacity: 30, enrolled_count: 5 },
  { id: 3, name: "SFWE434 - Cryptography", description: "Crypto.", department: "Software Engineering", year: null, is_elective: 1, capacity: 25, enrolled_count: 0 },
];

async function loginAsStudentWithDepartment(user) {
  api.login.mockResolvedValueOnce({
    access_token: "tok-student",
    role: "student",
    faculty: null,
    department: null,
  });
  api.setDepartment.mockResolvedValueOnce({
    faculty: "Faculty of Engineering",
    department: "Software Engineering",
  });
  api.fetchCourses.mockResolvedValue(COURSES);
  api.fetchMyRegistrations.mockResolvedValue([]);
  api.fetchRegistrationLock.mockResolvedValue({ locked: false, status: "none" });
  api.fetchMyAdvisor.mockResolvedValue({ email: null });

  render(<App />);

  await user.type(screen.getByPlaceholderText("E-posta"), "ali.kaya@final.edu.tr");
  await user.type(screen.getByPlaceholderText("Şifre"), "pass1234");
  await user.click(screen.getByRole("button", { name: "Giriş Yap" }));

  await user.click(await screen.findByText("Mühendislik Fakültesi"));
  await user.click(await screen.findByText("Yazılım Mühendisliği"));

  await screen.findByText("Kurslar");
}

describe("App auth flow", () => {
  let user;

  beforeEach(() => {
    user = userEvent.setup();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects an email that isn't in the name.surname@final.edu.tr format without calling the API", async () => {
    render(<App />);
    await user.type(screen.getByPlaceholderText("E-posta"), "not-a-final-email@gmail.com");
    await user.type(screen.getByPlaceholderText("Şifre"), "pass1234");
    await user.click(screen.getByRole("button", { name: "Giriş Yap" }));

    expect(await screen.findByText(/ad\.soyad@final\.edu\.tr/)).toBeInTheDocument();
    expect(api.login).not.toHaveBeenCalled();
  });

  it("shows an invalid-credentials error when login fails", async () => {
    api.login.mockRejectedValueOnce(new Error("Invalid email or password"));
    render(<App />);
    await user.type(screen.getByPlaceholderText("E-posta"), "ali.kaya@final.edu.tr");
    await user.type(screen.getByPlaceholderText("Şifre"), "wrongpass");
    await user.click(screen.getByRole("button", { name: "Giriş Yap" }));

    expect(await screen.findByText("E-posta veya şifre hatalı.")).toBeInTheDocument();
  });

  it("shows the faculty selection screen after a successful login with no department yet", async () => {
    api.login.mockResolvedValueOnce({ access_token: "tok-1", role: "student", faculty: null, department: null });
    render(<App />);
    await user.type(screen.getByPlaceholderText("E-posta"), "ali.kaya@final.edu.tr");
    await user.type(screen.getByPlaceholderText("Şifre"), "pass1234");
    await user.click(screen.getByRole("button", { name: "Giriş Yap" }));

    expect(await screen.findByText("Fakülte Seçin")).toBeInTheDocument();
  });

  it("routes an advisor straight to the advisor dashboard stub, skipping department selection", async () => {
    api.login.mockResolvedValueOnce({
      access_token: "tok-advisor",
      role: "advisor",
      faculty: "Faculty of Engineering",
      department: "Software Engineering",
    });
    render(<App />);
    await user.type(screen.getByPlaceholderText("E-posta"), "ayse.yilmaz@final.edu.tr");
    await user.type(screen.getByPlaceholderText("Şifre"), "pass1234");
    await user.click(screen.getByRole("button", { name: "Giriş Yap" }));

    expect(await screen.findByTestId("advisor-dashboard-stub")).toHaveTextContent("tok-advisor");
  });
});

describe("App course dashboard", () => {
  let user;

  beforeEach(() => {
    user = userEvent.setup();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("groups courses into year tabs and shows only the active tab's courses", async () => {
    await loginAsStudentWithDepartment(user);

    // Default tab is year1: only the Calculus course should be visible.
    expect(screen.getByText("MATH121 - Calculus-I")).toBeInTheDocument();
    expect(screen.queryByText("CMPE215 - Algorithms")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "2. Sınıf" }));
    expect(screen.getByText("CMPE215 - Algorithms")).toBeInTheDocument();
    expect(screen.queryByText("MATH121 - Calculus-I")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Seçmeli Dersler" }));
    expect(screen.getByText("SFWE434 - Cryptography")).toBeInTheDocument();
  });

  it("labels mandatory and elective courses distinctly", async () => {
    await loginAsStudentWithDepartment(user);
    const mandatoryCard = screen.getByText("MATH121 - Calculus-I").closest(".course-card");
    expect(within(mandatoryCard).getByText("Zorunlu")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Seçmeli Dersler" }));
    const electiveCard = screen.getByText("SFWE434 - Cryptography").closest(".course-card");
    expect(within(electiveCard).getByText("Seçmeli")).toBeInTheDocument();
  });

  it("registers for a course and refreshes the list", async () => {
    await loginAsStudentWithDepartment(user);
    api.registerForCourse.mockResolvedValueOnce({ id: 10, course_id: 1 });
    // refreshCourses() runs again after registering — reflect the new enrollment.
    api.fetchMyRegistrations.mockResolvedValue([{ id: 10, course_id: 1 }]);

    await user.click(screen.getByRole("button", { name: "Kayıt Ol" }));

    expect(api.registerForCourse).toHaveBeenCalledWith("tok-student", 1);
    expect(await screen.findByText(/kursuna kayıt başarılı!/)).toBeInTheDocument();
  });

  it("confirms the course selection after the user accepts the warning dialog", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await loginAsStudentWithDepartment(user);
    api.confirmRegistration.mockResolvedValueOnce({ locked: true });

    await user.click(screen.getByRole("button", { name: "Ders Seçimimi Onayla" }));

    expect(api.confirmRegistration).toHaveBeenCalledWith("tok-student");
    expect(await screen.findByText("Danışman Onayı Bekliyor")).toBeInTheDocument();
  });

  it("does not confirm when the user cancels the warning dialog", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    await loginAsStudentWithDepartment(user);

    await user.click(screen.getByRole("button", { name: "Ders Seçimimi Onayla" }));

    expect(api.confirmRegistration).not.toHaveBeenCalled();
  });
});
