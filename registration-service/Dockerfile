FROM golang:1.22-alpine AS builder

WORKDIR /app

COPY go.mod ./
RUN go mod download

COPY . .
RUN CGO_ENABLED=0 go build -o registration-service .

FROM alpine:3.20

WORKDIR /app
COPY --from=builder /app/registration-service .

EXPOSE 8003

CMD ["./registration-service"]
