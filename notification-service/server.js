require("dotenv").config();
const express = require("express");
const cors = require("cors");

const app = express();
const PORT = process.env.PORT || 8004;

app.use(cors());
app.use(express.json());

function log(level, ...args) {
  console.log(`${new Date().toISOString()} [notification-service] ${level}`, ...args);
}

// Request-level timing: logged as "METHOD path -> status Nms" for latency
// measurement (see docs/measurements.md).
app.use((req, res, next) => {
  const start = process.hrtime.bigint();
  res.on("finish", () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    log("INFO", `${req.method} ${req.path} -> ${res.statusCode} ${ms.toFixed(1)}ms`);
  });
  next();
});

app.get("/health", (req, res) => {
  res.json({ status: "ok", service: "notification-service" });
});

// In-memory log of notifications, useful for demoing/inspecting during the presentation
const notifications = [];

app.post("/notify", (req, res) => {
  const { user_id, course_id, message, type } = req.body;
  if (!user_id || !course_id) {
    return res.status(400).json({ detail: "user_id and course_id are required" });
  }
  const notification = {
    id: notifications.length + 1,
    user_id,
    course_id,
    type: type || "course_registration",
    message: message || `User ${user_id} successfully registered for course ${course_id}`,
    receivedAt: new Date().toISOString(),
  };
  notifications.push(notification);
  log("INFO", "Notification received:", notification);
  res.status(201).json(notification);
});

app.get("/notifications", (req, res) => {
  res.json(notifications);
});

app.use((err, req, res, next) => {
  log("ERROR", err);
  res.status(500).json({ detail: "Internal server error" });
});

// Only bind a port when run directly — tests require("./server") to get the
// Express app and drive it with supertest instead.
if (require.main === module) {
  app.listen(PORT, () => {
    log("INFO", `Notification service listening on port ${PORT}`);
  });
}

module.exports = app;
