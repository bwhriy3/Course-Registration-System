package main

import (
	"log"
	"os"
	"strconv"
	"time"

	"github.com/joho/godotenv"
)

type Config struct {
	Port                        string
	DBPath                      string
	AuthServiceURL              string
	CourseServiceURL            string
	NotificationServiceURL      string
	CourseServiceInternalSecret string
	HTTPClientTimeout           time.Duration
}

func LoadConfig() Config {
	if err := godotenv.Load(); err != nil {
		log.Println("[registration-service] no .env file found, using environment defaults")
	}

	timeoutSeconds, err := strconv.Atoi(getEnv("HTTP_CLIENT_TIMEOUT_SECONDS", "5"))
	if err != nil {
		timeoutSeconds = 5
	}

	return Config{
		Port:                        getEnv("PORT", "8003"),
		DBPath:                      getEnv("DB_PATH", "./registration.db"),
		AuthServiceURL:              getEnv("AUTH_SERVICE_URL", "http://localhost:8001"),
		CourseServiceURL:            getEnv("COURSE_SERVICE_URL", "http://localhost:8002"),
		NotificationServiceURL:      getEnv("NOTIFICATION_SERVICE_URL", "http://localhost:8004"),
		CourseServiceInternalSecret: getEnv("COURSE_SERVICE_INTERNAL_SECRET", "change-me-internal-secret"),
		HTTPClientTimeout:           time.Duration(timeoutSeconds) * time.Second,
	}
}

func getEnv(key, fallback string) string {
	if val, ok := os.LookupEnv(key); ok && val != "" {
		return val
	}
	return fallback
}
